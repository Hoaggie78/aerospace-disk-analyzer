import os
import sys
import json
import time
import heapq
import stat
import threading
import shutil
import urllib.parse
import webbrowser
import subprocess
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Global State
scan_progress = {
    'status': 'idle',  # idle, scanning, completed, cancelled, error
    'scanned_folders': 0,
    'scanned_files': 0,
    'total_size': 0,
    'current_folder': '',
    'elapsed_time': 0,
    'start_time': 0,
    'skipped_folders': 0
}

# Scan results cache
scan_root = "C:\\"
dir_file_size = {}   # path -> size of files directly in this folder
dir_total_size = {}  # path -> total size including all subfolders
dir_subdirs = {}     # path -> list of subfolders
top_files = []       # list of (size, path)
scan_lock = threading.Lock()
cancel_flag = threading.Event()

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

def get_static_file(filename):
    path = os.path.join(SCRIPT_DIR, filename)
    if os.path.exists(path):
        with open(path, 'r', encoding='utf-8') as f:
            return f.read()
    return None

def reveal_in_explorer(path):
    abs_path = os.path.abspath(path)
    if os.path.exists(abs_path):
        if os.path.isdir(abs_path):
            subprocess.Popen(['explorer', abs_path])
        else:
            subprocess.Popen(['explorer', '/select,', abs_path])

def delete_path(path, permanent=False):
    if not os.path.exists(path):
        return False, "File or folder does not exist."
        
    abs_path = os.path.abspath(path)
    drive = os.path.splitdrive(abs_path)[0] + "\\"
    
    # Critical security checks
    critical_paths = [
        drive.lower(), 
        os.path.join(drive, "windows").lower(),
        os.path.join(drive, "windows", "system32").lower(),
        os.path.join(drive, "program files").lower(),
        os.path.join(drive, "program files (x86)").lower(),
        os.path.join(drive, "users").lower()
    ]
    if abs_path.lower() in critical_paths:
        return False, "Access Denied: Deleting critical system folder is blocked for safety."
        
    try:
        if permanent:
            if os.path.isdir(abs_path):
                shutil.rmtree(abs_path)
            else:
                os.remove(abs_path)
            return True, "Item permanently deleted."
        else:
            # Recycle via PowerShell to Microsoft.VisualBasic
            is_dir = os.path.isdir(abs_path)
            method = "DeleteDirectory" if is_dir else "DeleteFile"
            path_escaped = abs_path.replace("'", "''")
            ps_cmd = f"Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::{method}('{path_escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')"
            res = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_cmd], capture_output=True, text=True)
            if res.returncode == 0:
                return True, "Item moved to Recycle Bin."
            else:
                return False, f"Recycle Bin failed: {res.stderr.strip() or 'Unknown error'}"
    except Exception as e:
        return False, str(e)

def get_dir_size_quick(path):
    total = 0
    try:
        if os.path.exists(path):
            with os.scandir(path) as it:
                for entry in it:
                    try:
                        if entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                        elif entry.is_dir(follow_symlinks=False):
                            total += get_dir_size_quick(entry.path)
                    except OSError:
                        continue
    except OSError:
        pass
    return total

def clean_dir_quick(path):
    deleted_bytes = 0
    errors = 0
    try:
        if os.path.exists(path):
            with os.scandir(path) as it:
                for entry in it:
                    try:
                        if entry.is_file(follow_symlinks=False):
                            size = entry.stat(follow_symlinks=False).st_size
                            os.remove(entry.path)
                            deleted_bytes += size
                        elif entry.is_dir(follow_symlinks=False):
                            d_bytes, d_errs = clean_dir_recursive(entry.path)
                            deleted_bytes += d_bytes
                            errors += d_errs
                    except OSError:
                        errors += 1
                        continue
    except OSError:
        errors += 1
    return deleted_bytes, errors

def clean_dir_recursive(path):
    deleted_bytes = 0
    errors = 0
    try:
        with os.scandir(path) as it:
            for entry in it:
                try:
                    if entry.is_file(follow_symlinks=False):
                        size = entry.stat(follow_symlinks=False).st_size
                        os.remove(entry.path)
                        deleted_bytes += size
                    elif entry.is_dir(follow_symlinks=False):
                        d_bytes, d_errs = clean_dir_recursive(entry.path)
                        deleted_bytes += d_bytes
                        errors += d_errs
                except OSError:
                    errors += 1
                    continue
        os.rmdir(path)
    except OSError:
        errors += 1
    return deleted_bytes, errors

def get_recycle_bin_size():
    ps_cmd = "(Get-ChildItem -Path 'C:\\$Recycle.Bin' -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum"
    res = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_cmd], capture_output=True, text=True)
    if res.returncode == 0:
        try:
            val = res.stdout.strip()
            return int(float(val)) if val else 0
        except ValueError:
            return 0
    return 0

def empty_recycle_bin():
    ps_cmd = "Clear-RecycleBin -Force -ErrorAction SilentlyContinue"
    res = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_cmd], capture_output=True, text=True)
    return res.returncode == 0

def check_cleanup_items():
    system_root = os.environ.get('SystemRoot', 'C:\\Windows')
    items = {
        'user_temp': {
            'name': 'User Temp Files',
            'path': os.environ.get('TEMP', ''),
            'size': 0,
            'description': 'Temporary files created by running programs in your user profile.'
        },
        'windows_temp': {
            'name': 'System Temp Files',
            'path': os.path.join(system_root, 'Temp'),
            'size': 0,
            'description': 'Temporary files generated by Windows updates and installers.'
        },
        'windows_logs': {
            'name': 'Windows Log Files',
            'path': os.path.join(system_root, 'Logs'),
            'size': 0,
            'description': 'Activity logs created by system components and installers.'
        }
    }
    
    # Calculate file sizes for dirs
    for key, item in items.items():
        if item['path'] and os.path.exists(item['path']):
            item['size'] = get_dir_size_quick(item['path'])
            
    # Add recycle bin size
    rb_size = get_recycle_bin_size()
    items['recycle_bin'] = {
        'name': 'Recycle Bin',
        'path': 'C:\\$Recycle.Bin',
        'size': rb_size,
        'description': 'Files deleted from Windows Explorer waiting to be emptied.'
    }
    
    return items

def build_pruned_tree(current_path, max_depth, min_size=50*1024*1024):
    if max_depth < 0:
        return None
        
    size = dir_total_size.get(current_path, 0)
    if size < min_size:
        return None
        
    node = {
        'name': os.path.basename(current_path) or current_path,
        'path': current_path,
        'size': size,
        'children': []
    }
    
    children_paths = dir_subdirs.get(current_path, [])
    filtered_children = [c for c in children_paths if dir_total_size.get(c, 0) >= min_size]
    sorted_children = sorted(filtered_children, key=lambda c: dir_total_size.get(c, 0), reverse=True)
    
    # Keep only the top 8 children to keep the treemap representation clean
    for child in sorted_children[:8]:
        child_node = build_pruned_tree(child, max_depth - 1, min_size)
        if child_node:
            node['children'].append(child_node)
            
    children_sum = sum(c['size'] for c in node['children'])
    other_size = size - children_sum
    if other_size > 0:
        node['children'].append({
            'name': '[Files/Other]',
            'path': current_path,
            'size': other_size,
            'children': []
        })
        
    return node

def run_scan(root_path, exclude_list=None):
    global scan_root, top_files, dir_file_size, dir_total_size, dir_subdirs
    if exclude_list is None:
        exclude_list = []
        
    root_path = os.path.abspath(root_path)
    excludes = {os.path.abspath(p).lower() for p in exclude_list}
    
    with scan_lock:
        scan_progress['status'] = 'scanning'
        scan_progress['scanned_folders'] = 0
        scan_progress['scanned_files'] = 0
        scan_progress['total_size'] = 0
        scan_progress['skipped_folders'] = 0
        scan_progress['start_time'] = time.time()
        scan_progress['elapsed_time'] = 0
        scan_progress['current_folder'] = root_path
        scan_root = root_path
        
        dir_file_size.clear()
        dir_total_size.clear()
        dir_subdirs.clear()
        
        largest_files_heap = []
        cancel_flag.clear()
        
    queue = deque([root_path])
    visited = {root_path}
    
    try:
        while queue and not cancel_flag.is_set():
            current = queue.popleft()
            
            if current.lower() in excludes:
                continue
                
            scan_progress['current_folder'] = current
            scan_progress['elapsed_time'] = int(time.time() - scan_progress['start_time'])
            
            local_file_size = 0
            subdirs = []
            
            try:
                with os.scandir(current) as it:
                    for entry in it:
                        if cancel_flag.is_set():
                            break
                            
                        # Detect symbolic links/junctions (reparse points)
                        try:
                            is_reparse = False
                            if entry.is_symlink():
                                is_reparse = True
                            else:
                                st = entry.stat(follow_symlinks=False)
                                if st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                                    is_reparse = True
                        except OSError:
                            is_reparse = True  # skip if stat fails
                            
                        if is_reparse:
                            continue
                            
                        try:
                            if entry.is_file(follow_symlinks=False):
                                size = entry.stat(follow_symlinks=False).st_size
                                local_file_size += size
                                scan_progress['scanned_files'] += 1
                                scan_progress['total_size'] += size
                                
                                # Track top files using heap
                                if len(largest_files_heap) < 100:
                                    heapq.heappush(largest_files_heap, (size, entry.path))
                                elif size > largest_files_heap[0][0]:
                                    heapq.heapreplace(largest_files_heap, (size, entry.path))
                                    
                            elif entry.is_dir(follow_symlinks=False):
                                if entry.path not in visited:
                                    visited.add(entry.path)
                                    subdirs.append(entry.path)
                        except OSError:
                            continue
            except (PermissionError, FileNotFoundError):
                scan_progress['skipped_folders'] += 1
                continue
            except OSError:
                scan_progress['skipped_folders'] += 1
                continue
                
            dir_file_size[current] = local_file_size
            dir_total_size[current] = local_file_size
            dir_subdirs[current] = subdirs
            
            queue.extend(subdirs)
            scan_progress['scanned_folders'] += 1
            
            if scan_progress['scanned_folders'] % 500 == 0:
                scan_progress['elapsed_time'] = int(time.time() - scan_progress['start_time'])
                
        # Propagate sizes bottom-up
        if not cancel_flag.is_set():
            # Sort directories by length (deepest path first)
            all_folders = sorted(dir_file_size.keys(), key=len, reverse=True)
            for folder in all_folders:
                if folder == root_path:
                    continue
                parent = os.path.dirname(folder)
                if parent and parent != folder and parent in dir_total_size:
                    dir_total_size[parent] += dir_total_size[folder]
                    
            with scan_lock:
                top_files = sorted(largest_files_heap, key=lambda x: x[0], reverse=True)
                scan_progress['status'] = 'completed'
        else:
            with scan_lock:
                scan_progress['status'] = 'cancelled'
                
    except Exception as e:
        with scan_lock:
            scan_progress['status'] = 'error'
            scan_progress['error_message'] = str(e)
            
    scan_progress['elapsed_time'] = int(time.time() - scan_progress['start_time'])

class DiskAnalyzerHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass  # Suppress verbose requests logging in console
        
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        
        if path == "/" or path == "/index.html":
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            content = get_static_file("index.html") or "<h1>Missing index.html</h1>"
            self.wfile.write(content.encode("utf-8"))
            
        elif path == "/style.css":
            self.send_response(200)
            self.send_header("Content-Type", "text/css; charset=utf-8")
            self.end_headers()
            content = get_static_file("style.css") or "/* Missing style.css */"
            self.wfile.write(content.encode("utf-8"))
            
        elif path == "/app.js":
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.end_headers()
            content = get_static_file("app.js") or "/* Missing app.js */"
            self.wfile.write(content.encode("utf-8"))
            
        elif path == "/api/status":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            with scan_lock:
                try:
                    total, used, free = shutil.disk_usage(scan_root)
                except Exception:
                    total, used, free = 0, 0, 0
                    
                resp = {
                    'progress': scan_progress.copy(),
                    'drive': {
                        'root': scan_root,
                        'total': total,
                        'used': used,
                        'free': free
                    }
                }
                resp['progress'].pop('start_time', None)
                self.wfile.write(json.dumps(resp).encode("utf-8"))
                
        elif path == "/api/results":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            with scan_lock:
                # Build depth-3 pruned tree for Treemap (min size 50MB)
                treemap_data = build_pruned_tree(scan_root, max_depth=3, min_size=50*1024*1024)
                
                # Fetch root level folders
                root_subfolders = []
                for child_path in dir_subdirs.get(scan_root, []):
                    root_subfolders.append({
                        'name': os.path.basename(child_path) or child_path,
                        'path': child_path,
                        'size': dir_total_size.get(child_path, 0),
                        'has_children': len(dir_subdirs.get(child_path, [])) > 0
                    })
                root_subfolders = sorted(root_subfolders, key=lambda x: x['size'], reverse=True)
                
                resp = {
                    'root': scan_root,
                    'top_files': [{'size': s, 'path': p} for s, p in top_files],
                    'root_subfolders': root_subfolders,
                    'treemap': treemap_data
                }
                self.wfile.write(json.dumps(resp).encode("utf-8"))
                
        elif path == "/api/dir":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            dir_path = query.get('path', [''])[0]
            dir_path = urllib.parse.unquote(dir_path)
            
            with scan_lock:
                subfolders = []
                child_paths = dir_subdirs.get(dir_path, [])
                for child_path in child_paths:
                    subfolders.append({
                        'name': os.path.basename(child_path) or child_path,
                        'path': child_path,
                        'size': dir_total_size.get(child_path, 0),
                        'has_children': len(dir_subdirs.get(child_path, [])) > 0
                    })
                subfolders = sorted(subfolders, key=lambda x: x['size'], reverse=True)
                self.wfile.write(json.dumps(subfolders).encode("utf-8"))
                
        elif path == "/api/cleanup-check":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            items = check_cleanup_items()
            self.wfile.write(json.dumps(items).encode("utf-8"))
            
        else:
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b"Not Found")
            
    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        
        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length).decode('utf-8') if content_length > 0 else ""
        
        try:
            data = json.loads(body) if body else {}
        except json.JSONDecodeError:
            data = {}
            
        if path == "/api/scan":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            scan_path = data.get("path", "C:\\")
            excludes = data.get("excludes", [])
            
            if scan_progress['status'] == 'scanning':
                self.wfile.write(json.dumps({"success": False, "message": "Scan already running."}).encode("utf-8"))
                return
                
            t = threading.Thread(target=run_scan, args=(scan_path, excludes), daemon=True)
            t.start()
            
            self.wfile.write(json.dumps({"success": True, "message": "Scan initiated."}).encode("utf-8"))
            
        elif path == "/api/cancel":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            cancel_flag.set()
            self.wfile.write(json.dumps({"success": True, "message": "Scan cancellation triggered."}).encode("utf-8"))
            
        elif path == "/api/open":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            target_path = data.get("path", "")
            if target_path and os.path.exists(target_path):
                reveal_in_explorer(target_path)
                self.wfile.write(json.dumps({"success": True, "message": "Folder revealed."}).encode("utf-8"))
            else:
                self.wfile.write(json.dumps({"success": False, "message": "Path does not exist."}).encode("utf-8"))
                
        elif path == "/api/delete":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            target_path = data.get("path", "")
            permanent = data.get("permanent", False)
            
            success, msg = delete_path(target_path, permanent)
            self.wfile.write(json.dumps({"success": success, "message": msg}).encode("utf-8"))
            
        elif path == "/api/cleanup-run":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            
            target = data.get("target", "")
            success = False
            freed_bytes = 0
            msg = ""
            
            if target == "recycle_bin":
                success = empty_recycle_bin()
                msg = "Recycle Bin has been emptied." if success else "Failed to empty Recycle Bin."
            else:
                items = check_cleanup_items()
                if target in items:
                    t_path = items[target]['path']
                    if t_path and os.path.exists(t_path):
                        freed_bytes, errors = clean_dir_quick(t_path)
                        success = True
                        msg = f"Cleaned {items[target]['name']}. Freed {freed_bytes / (1024*1024):.2f} MB. {errors} lockouts/errors."
                    else:
                        msg = "Target folder does not exist."
                else:
                    msg = "Unknown cleanup target."
                    
            self.wfile.write(json.dumps({"success": success, "message": msg, "freed_bytes": freed_bytes}).encode("utf-8"))
            
        else:
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b"Not Found")

def start_server(port=8888):
    server_address = ('127.0.0.1', port)
    try:
        httpd = ThreadingHTTPServer(server_address, DiskAnalyzerHandler)
        print(f"AeroSpace Disk Analyzer server started at http://127.0.0.1:{port}")
        
        # Open in default browser
        webbrowser.open(f"http://127.0.0.1:{port}")
        
        httpd.serve_forever()
    except OSError as e:
        if e.errno == 98 or e.errno == 10048: # Port already in use
            print(f"Port {port} is in use. Trying port {port+1}...")
            start_server(port + 1)
        else:
            raise

if __name__ == '__main__':
    # Initialize disk metrics
    try:
        total, used, free = shutil.disk_usage("C:\\")
        print(f"C: Drive Detected. Capacity: {total/(1024**3):.1f} GB, Used: {used/(1024**3):.1f} GB, Free: {free/(1024**3):.1f} GB")
    except Exception:
        pass
        
    start_server(8888)
