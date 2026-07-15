// State variables
let isScanning = false;
let pollInterval = null;
let currentScanRoot = "C:\\";
let activeTab = "tabTree";

// Folder Tree State
let rootSubfolders = [];
let treeDataMap = new Map(); // path -> Array of child folders
let expandedPaths = new Set(); // Set of paths currently expanded

// Treemap State
let treemapStack = []; // Stack of nodes for zoom history
let currentTreemapNode = null;

// Modal State
let deleteTarget = null;
let deletePermanent = false;
let deleteCallback = null;

// DOM Elements
const elements = {
    scanPath: document.getElementById('scanPath'),
    excludePaths: document.getElementById('excludePaths'),
    btnBrowse: document.getElementById('btnBrowse'),
    btnStartScan: document.getElementById('btnStartScan'),
    btnCancelScan: document.getElementById('btnCancelScan'),
    
    // Status metrics
    statusBadge: document.getElementById('statusBadge'),
    elapsedTime: document.getElementById('elapsedTime'),
    foldersScanned: document.getElementById('foldersScanned'),
    filesScanned: document.getElementById('filesScanned'),
    totalSizeScanned: document.getElementById('totalSizeScanned'),
    skippedFolders: document.getElementById('skippedFolders'),
    currentFolderPath: document.getElementById('currentFolderPath'),
    
    // Drive capacity
    driveStatsText: document.getElementById('driveStatsText'),
    driveProgressBar: document.getElementById('driveProgressBar'),
    
    // Tabs
    tabButtons: document.querySelectorAll('.tab-btn'),
    tabPanels: document.querySelectorAll('.tab-panel'),
    
    // Folder tree
    breadcrumbsRoot: document.getElementById('breadcrumbsRoot'),
    treeBreadcrumbs: document.getElementById('treeBreadcrumbs'),
    explorerTreeBody: document.getElementById('explorerTreeBody'),
    
    // Treemap
    treemapContainer: document.getElementById('treemapContainer'),
    btnZoomOutTreemap: document.getElementById('btnZoomOutTreemap'),
    
    // Largest files
    largestFilesBody: document.getElementById('largestFilesBody'),
    fileSearch: document.getElementById('fileSearch'),
    
    // Cleanup
    cleanupGrid: document.getElementById('cleanupGrid'),
    cleanupLogs: document.getElementById('cleanupLogs'),
    
    // Modal
    confirmModal: document.getElementById('confirmModal'),
    modalTitle: document.getElementById('modalTitle'),
    modalMessage: document.getElementById('modalMessage'),
    modalWarningText: document.getElementById('modalWarningText'),
    btnModalCancel: document.getElementById('btnModalCancel'),
    btnModalConfirm: document.getElementById('btnModalConfirm'),
    btnModalClose: document.getElementById('btnModalClose')
};

// Format utilities
function formatBytes(bytes, decimals = 2) {
    if (bytes === 0 || bytes === undefined || bytes === null) return '0 Bytes';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

// Initial status load
document.addEventListener('DOMContentLoaded', () => {
    checkStatus();
    setupEventListeners();
    loadCleanupCheck();
});

// Setup Events
function setupEventListeners() {
    // Scan control
    elements.btnStartScan.addEventListener('click', startScan);
    elements.btnCancelScan.addEventListener('click', cancelScan);
    elements.btnBrowse.addEventListener('click', () => {
        elements.scanPath.value = "C:\\";
    });
    
    // Tabs navigation
    elements.tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const targetTab = btn.getAttribute('data-tab');
            switchTab(targetTab);
        });
    });
    
    // Search filter for files
    elements.fileSearch.addEventListener('keyup', filterFilesTable);
    
    // Treemap zoom out
    elements.btnZoomOutTreemap.addEventListener('click', zoomOutTreemap);
    
    // Modal controls
    elements.btnModalCancel.addEventListener('click', hideModal);
    elements.btnModalClose.addEventListener('click', hideModal);
    elements.btnModalConfirm.addEventListener('click', confirmModalAction);
    elements.confirmModal.addEventListener('click', (e) => {
        if (e.target === elements.confirmModal) hideModal();
    });
}

// Switch Tab
function switchTab(tabId) {
    activeTab = tabId;
    elements.tabButtons.forEach(btn => {
        if (btn.getAttribute('data-tab') === tabId) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
    
    elements.tabPanels.forEach(panel => {
        if (panel.id === tabId) {
            panel.classList.add('active');
        } else {
            panel.classList.remove('active');
        }
    });
}

// Status check and polling control
async function checkStatus() {
    try {
        const response = await fetch('/api/status');
        const data = await response.json();
        
        updateDriveStats(data.drive);
        updateProgressUI(data.progress);
        
        if (data.progress.status === 'scanning') {
            isScanning = true;
            elements.btnStartScan.disabled = true;
            elements.btnCancelScan.disabled = false;
            if (!pollInterval) {
                pollInterval = setInterval(checkStatus, 500);
            }
        } else {
            if (isScanning) {
                // If it transitioned from scanning to done/error/cancel
                isScanning = false;
                elements.btnStartScan.disabled = false;
                elements.btnCancelScan.disabled = true;
                clearInterval(pollInterval);
                pollInterval = null;
                
                if (data.progress.status === 'completed') {
                    addLog("Analysis finished. Processing results...", "system");
                    fetchResults();
                } else if (data.progress.status === 'cancelled') {
                    addLog("Analysis cancelled by user.", "error");
                } else if (data.progress.status === 'error') {
                    addLog(`Analysis aborted: ${data.progress.error_message || 'Internal Error'}`, "error");
                }
            }
        }
    } catch (e) {
        console.error("Failed to check status", e);
    }
}

// Update Global Drive stats
function updateDriveStats(drive) {
    if (!drive || drive.total === 0) return;
    currentScanRoot = drive.root;
    
    const percentage = ((drive.used / drive.total) * 100).toFixed(1);
    elements.driveStatsText.textContent = `${formatBytes(drive.used)} Used / ${formatBytes(drive.free)} Free (Total: ${formatBytes(drive.total)})`;
    elements.driveProgressBar.style.width = `${percentage}%`;
    
    // Warning styling for capacity bar
    if (percentage > 90) {
        elements.driveProgressBar.style.background = 'linear-gradient(135deg, #ef4444, #f43f5e)';
    } else if (percentage > 75) {
        elements.driveProgressBar.style.background = 'linear-gradient(135deg, #f59e0b, #ef4444)';
    } else {
        elements.driveProgressBar.style.background = 'var(--primary-grad)';
    }
}

// Update Sidebar Stats
function updateProgressUI(progress) {
    elements.elapsedTime.textContent = `${progress.elapsed_time}s`;
    elements.foldersScanned.textContent = progress.scanned_folders.toLocaleString();
    elements.filesScanned.textContent = progress.scanned_files.toLocaleString();
    elements.totalSizeScanned.textContent = formatBytes(progress.total_size);
    elements.skippedFolders.textContent = progress.skipped_folders.toLocaleString();
    
    // Badge Class
    elements.statusBadge.className = `progress-status-badge ${progress.status}`;
    elements.statusBadge.textContent = progress.status;
    
    if (progress.status === 'scanning' && progress.current_folder) {
        elements.currentFolderPath.textContent = progress.current_folder;
    } else {
        elements.currentFolderPath.textContent = "-";
    }
}

// Trigger Scan
async function startScan() {
    const targetPath = elements.scanPath.value.trim();
    if (!targetPath) return;
    
    const excludesText = elements.excludePaths.value;
    const excludes = excludesText ? excludesText.split(',').map(e => e.trim()).filter(e => e.length > 0) : [];
    
    addLog(`Starting analysis on path: ${targetPath}...`, "system");
    
    try {
        const response = await fetch('/api/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: targetPath, excludes: excludes })
        });
        const data = await response.json();
        
        if (data.success) {
            isScanning = true;
            elements.btnStartScan.disabled = true;
            elements.btnCancelScan.disabled = false;
            pollInterval = setInterval(checkStatus, 500);
        } else {
            addLog(`Failed to start analysis: ${data.message}`, "error");
        }
    } catch (e) {
        addLog(`Network error starting scan: ${e.message}`, "error");
    }
}

// Cancel Scan
async function cancelScan() {
    try {
        const response = await fetch('/api/cancel', { method: 'POST' });
        const data = await response.json();
        if (data.success) {
            addLog("Cancellation request submitted.", "system");
        }
    } catch (e) {
        console.error("Cancel failed", e);
    }
}

// Fetch scan results
async function fetchResults() {
    try {
        const response = await fetch('/api/results');
        const data = await response.json();
        
        elements.breadcrumbsRoot.textContent = data.root;
        elements.breadcrumbsRoot.onclick = () => resetTreeView(data.root);
        
        rootSubfolders = data.root_subfolders;
        treeDataMap.clear();
        expandedPaths.clear();
        
        // Cache root folders
        treeDataMap.set(data.root, data.root_subfolders);
        
        renderTreeView(data.root);
        
        // Treemap setup
        if (data.treemap) {
            currentTreemapNode = data.treemap;
            treemapStack = [];
            renderTreemap();
        } else {
            elements.treemapContainer.innerHTML = '<div class="table-empty-state">No large folders found for map.</div>';
        }
        
        // Largest Files Table
        renderLargestFiles(data.top_files);
        
        // Recheck cleanup
        loadCleanupCheck();
        
    } catch (e) {
        console.error("Failed to fetch results", e);
        addLog("Failed to fetch scan results.", "error");
    }
}

// RENDER FOLDER EXPLORER TREE VIEW
function renderTreeView(rootPath) {
    const tbody = elements.explorerTreeBody;
    tbody.innerHTML = '';
    
    const folders = treeDataMap.get(rootPath) || [];
    
    if (folders.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="table-empty-state">No folders scanned in this directory.</td></tr>';
        return;
    }
    
    // Get total size of this node to calculate percentage
    let parentSize = 0;
    if (rootPath === currentScanRoot) {
        // If we are at the scan root, calculate sum of root subfolders size
        parentSize = folders.reduce((sum, f) => sum + f.size, 0);
    } else {
        // Find parent size in treeDataMap (we can fetch it or read it)
        parentSize = getFolderSize(rootPath);
    }
    
    folders.forEach(folder => {
        createFolderRow(folder, tbody, 0, parentSize);
    });
}

function getFolderSize(path) {
    // Traverse cached maps to find folder size
    for (const [parent, children] of treeDataMap.entries()) {
        const found = children.find(c => c.path === path);
        if (found) return found.size;
    }
    return 0;
}

// Reset Tree Explorer to Root Scan path
function resetTreeView(rootPath) {
    elements.treeBreadcrumbs.innerHTML = `<span>Root:</span> <strong style="cursor:pointer;" onclick="resetTreeView('${rootPath.replace(/\\/g, '\\\\')}')">${rootPath}</strong>`;
    renderTreeView(rootPath);
}

// Render breadcrumb navigation
function updateTreeBreadcrumbs(path) {
    elements.treeBreadcrumbs.innerHTML = '';
    
    // Add C:\ root link
    const rootSpan = document.createElement('span');
    rootSpan.className = 'breadcrumb-link';
    rootSpan.textContent = currentScanRoot;
    rootSpan.onclick = () => resetTreeView(currentScanRoot);
    elements.treeBreadcrumbs.appendChild(rootSpan);
    
    // Split subdirs
    const subpath = path.slice(currentScanRoot.length);
    if (!subpath) return;
    
    const parts = subpath.split('\\').filter(p => p.length > 0);
    let cumulative = currentScanRoot;
    
    parts.forEach((part, index) => {
        elements.treeBreadcrumbs.appendChild(document.createTextNode(' \u276F '));
        
        cumulative = cumulative + (cumulative.endsWith('\\') ? '' : '\\') + part;
        
        const pathRef = cumulative;
        const span = document.createElement('span');
        span.className = 'breadcrumb-link';
        span.textContent = part;
        span.onclick = () => resetTreeView(pathRef);
        
        elements.treeBreadcrumbs.appendChild(span);
    });
}

// Create individual folder row in the table
function createFolderRow(folder, container, depth, parentSize) {
    const tr = document.createElement('tr');
    tr.setAttribute('data-path', folder.path);
    tr.setAttribute('data-depth', depth);
    
    const percent = parentSize > 0 ? ((folder.size / parentSize) * 100).toFixed(1) : '0.0';
    
    // Folder name cell with indentation
    const tdName = document.createElement('td');
    tdName.style.paddingLeft = `${depth * 20 + 16}px`;
    
    const cellWrapper = document.createElement('div');
    cellWrapper.className = 'folder-name-cell';
    
    // Expand toggle button
    const expandBtn = document.createElement('div');
    expandBtn.className = 'expand-btn';
    if (folder.has_children) {
        expandBtn.textContent = '\u25B8'; // Right pointing triangle
        expandBtn.onclick = (e) => {
            e.stopPropagation();
            toggleFolderExpand(folder.path, tr, depth);
        };
    } else {
        expandBtn.innerHTML = '&nbsp;';
    }
    cellWrapper.appendChild(expandBtn);
    
    // Folder SVG icon
    const iconSvg = `<svg class="folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;
    cellWrapper.insertAdjacentHTML('beforeend', iconSvg);
    
    // Folder Name label
    const nameLabel = document.createElement('span');
    nameLabel.textContent = folder.name;
    nameLabel.style.overflow = 'hidden';
    nameLabel.style.textOverflow = 'ellipsis';
    nameLabel.style.whiteSpace = 'nowrap';
    cellWrapper.appendChild(nameLabel);
    
    // Double click to drill down breadcrumbs
    cellWrapper.ondblclick = () => {
        updateTreeBreadcrumbs(folder.path);
        renderTreeView(folder.path);
    };
    
    tdName.appendChild(cellWrapper);
    tr.appendChild(tdName);
    
    // Size cell
    const tdSize = document.createElement('td');
    tdSize.style.textAlign = 'right';
    tdSize.style.fontFamily = 'monospace';
    tdSize.textContent = formatBytes(folder.size);
    tr.appendChild(tdSize);
    
    // Percentage bar cell
    const tdPct = document.createElement('td');
    tdPct.innerHTML = `
        <div class="size-percentage-wrapper">
            <span class="percent-label">${percent}%</span>
            <div class="percent-track">
                <div class="percent-bar" style="width: ${percent}%;"></div>
            </div>
        </div>
    `;
    tr.appendChild(tdPct);
    
    // Row Actions cell
    const tdActions = document.createElement('td');
    tdActions.innerHTML = `
        <div class="row-actions">
            <button class="btn-icon open" title="Reveal in File Explorer">
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
            </button>
            <button class="btn-icon delete" title="Move to Recycle Bin">
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
            </button>
        </div>
    `;
    
    // Event bindings for row action buttons
    tdActions.querySelector('.open').addEventListener('click', (e) => {
        e.stopPropagation();
        revealInExplorer(folder.path);
    });
    
    tdActions.querySelector('.delete').addEventListener('click', (e) => {
        e.stopPropagation();
        showDeleteConfirmation(folder.path, false, () => {
            // Remove row and child rows from DOM
            tr.remove();
            removeSubTreeDOM(folder.path);
        });
    });
    
    tr.appendChild(tdActions);
    
    // Insert into container
    container.appendChild(tr);
}

// Collapsing/Expanding folder tree rows in-place
async function toggleFolderExpand(folderPath, rowElement, depth) {
    const expandBtn = rowElement.querySelector('.expand-btn');
    
    if (expandedPaths.has(folderPath)) {
        // Collapse folder
        expandedPaths.delete(folderPath);
        expandBtn.classList.remove('expanded');
        expandBtn.textContent = '\u25B8';
        removeSubTreeDOM(folderPath);
    } else {
        // Expand folder
        expandedPaths.add(folderPath);
        expandBtn.classList.add('expanded');
        expandBtn.textContent = '\u25BE'; // Down pointing triangle
        
        let children = treeDataMap.get(folderPath);
        
        // If not cached, fetch from backend API
        if (!children) {
            try {
                rowElement.classList.add('loading-row');
                const response = await fetch(`/api/dir?path=${encodeURIComponent(folderPath)}`);
                children = await response.json();
                treeDataMap.set(folderPath, children);
                rowElement.classList.remove('loading-row');
            } catch (e) {
                console.error("Failed to load child directory", e);
                rowElement.classList.remove('loading-row');
                return;
            }
        }
        
        // Insert child rows immediately following the clicked row
        let insertAfter = rowElement;
        const parentSize = folderSizeInCache(folderPath);
        
        children.forEach(child => {
            const nextTbody = document.createElement('tbody');
            createFolderRow(child, nextTbody, depth + 1, parentSize);
            const childRow = nextTbody.firstElementChild;
            insertAfter.parentNode.insertBefore(childRow, insertAfter.nextSibling);
            insertAfter = childRow;
        });
    }
}

function folderSizeInCache(path) {
    for (const [parent, children] of treeDataMap.entries()) {
        const item = children.find(c => c.path === path);
        if (item) return item.size;
    }
    return 0;
}

// Helper to remove expanded subdirs from DOM when parent collapsed
function removeSubTreeDOM(parentPath) {
    const rows = Array.from(elements.explorerTreeBody.querySelectorAll('tr'));
    rows.forEach(row => {
        const path = row.getAttribute('data-path');
        if (path && path !== parentPath && path.startsWith(parentPath)) {
            row.remove();
            expandedPaths.delete(path);
        }
    });
}

// RENDER VISUAL TREEMAP
function renderTreemap() {
    const container = elements.treemapContainer;
    container.innerHTML = '';
    
    if (!currentTreemapNode) return;
    
    // Update zoom button status
    elements.btnZoomOutTreemap.disabled = treemapStack.length === 0;
    
    const children = currentTreemapNode.children || [];
    if (children.length === 0) {
        container.innerHTML = `<div class="table-empty-state">No subdirectories in "${currentTreemapNode.name}"</div>`;
        return;
    }
    
    // Calculate total size of rendering elements
    const sumSize = children.reduce((sum, c) => sum + c.size, 0);
    
    // Sort descending by size
    const sorted = [...children].sort((a,b) => b.size - a.size);
    
    // Setup Grid Areas using flexbox with flex-grow
    container.className = 'treemap-grid-flex';
    container.style.display = 'flex';
    container.style.flexWrap = 'wrap';
    container.style.width = '100%';
    container.style.height = '100%';
    container.style.minHeight = '480px';
    container.style.gap = '6px';
    
    sorted.forEach((node) => {
        const percentage = sumSize > 0 ? (node.size / sumSize) * 100 : 0;
        if (percentage < 1.0) return; // Skip extremely small blocks to avoid UI clutter
        
        const block = document.createElement('div');
        block.className = 'treemap-block';
        
        // Define size color category
        if (node.size > 10 * 1024 * 1024 * 1024) {
            block.classList.add('size-huge');
        } else if (node.size > 1024 * 1024 * 1024) {
            block.classList.add('size-large');
        } else if (node.size > 100 * 1024 * 1024) {
            block.classList.add('size-medium');
        } else {
            block.classList.add('size-small');
        }
        
        // Apply sizing proportionally
        // We set flex basis based on percentage width
        block.style.flex = `${percentage} ${percentage} calc(${percentage}% - 12px)`;
        block.style.minWidth = '140px';
        block.style.minHeight = '120px';
        
        block.innerHTML = `
            <div class="treemap-block-name" title="${node.path}">${node.name}</div>
            <div class="treemap-block-size">${formatBytes(node.size)} (${percentage.toFixed(1)}%)</div>
        `;
        
        // Block action
        block.onclick = () => {
            if (node.children && node.children.length > 0) {
                treemapStack.push(currentTreemapNode);
                currentTreemapNode = node;
                renderTreemap();
            } else {
                // If no children, reveal folder in Explorer
                revealInExplorer(node.path);
            }
        };
        
        container.appendChild(block);
    });
}

function zoomOutTreemap() {
    if (treemapStack.length > 0) {
        currentTreemapNode = treemapStack.pop();
        renderTreemap();
    }
}

// RENDER LARGEST FILES TABLE
let allFilesData = [];

function renderLargestFiles(files) {
    allFilesData = files || [];
    filterFilesTable();
}

function filterFilesTable() {
    const tbody = elements.largestFilesBody;
    tbody.innerHTML = '';
    
    const query = elements.fileSearch.value.trim().toLowerCase();
    
    const filtered = allFilesData.filter(file => {
        const name = file.path.split('\\').pop() || '';
        return name.toLowerCase().includes(query);
    });
    
    if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="table-empty-state">No matching files found.</td></tr>';
        return;
    }
    
    filtered.forEach(file => {
        const tr = document.createElement('tr');
        const filename = file.path.split('\\').pop() || file.path;
        const dirPath = file.path.substring(0, file.path.length - filename.length - 1);
        
        tr.innerHTML = `
            <td style="font-weight: 600; color: #f8fafc;">${filename}</td>
            <td style="text-align: right; font-family: monospace;">${formatBytes(file.size)}</td>
            <td style="color: var(--text-muted); font-size: 11px; word-break: break-all;">${dirPath}</td>
            <td style="text-align: center;">
                <div class="row-actions">
                    <button class="btn-icon open" title="Reveal File in Explorer">
                        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                    </button>
                    <button class="btn-icon delete" title="Recycle File">
                        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
                    </button>
                </div>
            </td>
        `;
        
        tr.querySelector('.open').onclick = () => revealInExplorer(file.path);
        tr.querySelector('.delete').onclick = () => {
            showDeleteConfirmation(file.path, false, () => {
                // Remove file from dataset and redraw
                allFilesData = allFilesData.filter(f => f.path !== file.path);
                tr.remove();
            });
        };
        
        tbody.appendChild(tr);
    });
}

// QUICK CLEANUP PANEL
async function loadCleanupCheck() {
    try {
        elements.cleanupGrid.innerHTML = `
            <div class="cleanup-card glass loader-card">
                <p>Analyzing system cache sizes...</p>
            </div>
        `;
        
        const response = await fetch('/api/cleanup-check');
        const data = await response.json();
        
        elements.cleanupGrid.innerHTML = '';
        
        for (const [key, item] of Object.entries(data)) {
            const card = document.createElement('div');
            card.className = 'cleanup-card glass';
            
            card.innerHTML = `
                <div class="cleanup-card-title">${item.name}</div>
                <div class="cleanup-card-desc">${item.description}</div>
                <div class="cleanup-card-size">${formatBytes(item.size)}</div>
                <button class="btn-success btn-sm btn-clean" ${item.size === 0 ? 'disabled' : ''}>
                    Clean Now
                </button>
            `;
            
            const btnClean = card.querySelector('.btn-clean');
            btnClean.onclick = () => {
                showDeleteConfirmation(item.path, true, () => runCleanup(key, btnClean));
            };
            
            elements.cleanupGrid.appendChild(card);
        }
    } catch (e) {
        console.error("Cleanup check failed", e);
        elements.cleanupGrid.innerHTML = '<div class="table-empty-state">Failed to query cleanup sizes.</div>';
    }
}

async function runCleanup(targetKey, buttonElement) {
    try {
        buttonElement.disabled = true;
        buttonElement.textContent = "Cleaning...";
        addLog(`Initiating cleanup task for ${targetKey}...`, "system");
        
        const response = await fetch('/api/cleanup-run', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: targetKey })
        });
        const data = await response.json();
        
        if (data.success) {
            addLog(`Success: ${data.message}`, "system");
        } else {
            addLog(`Error: ${data.message}`, "error");
        }
        
        // Refresh cards
        loadCleanupCheck();
        
    } catch (e) {
        addLog(`Failed to run cleanup: ${e.message}`, "error");
        buttonElement.disabled = false;
        buttonElement.textContent = "Clean Now";
    }
}

// SYSTEM LOGS LOGGER
function addLog(message, type = "system") {
    const entry = document.createElement('p');
    entry.className = `log-entry ${type}`;
    
    const now = new Date();
    const timeStr = now.toTimeString().split(' ')[0];
    entry.textContent = `[${timeStr}] ${message}`;
    
    elements.cleanupLogs.appendChild(entry);
    elements.cleanupLogs.scrollTop = elements.cleanupLogs.scrollHeight;
}

// REVEAL FILE / FOLDER
async function revealInExplorer(path) {
    try {
        const response = await fetch('/api/open', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: path })
        });
        const data = await response.json();
        if (!data.success) {
            alert(`Could not open location: ${data.message}`);
        }
    } catch (e) {
        console.error("Failed to reveal folder", e);
    }
}

// MODAL HANDLING
function showDeleteConfirmation(path, isCleanup = false, onSuccessCallback = null) {
    deleteTarget = path;
    deleteCallback = onSuccessCallback;
    
    elements.modalTitle.textContent = isCleanup ? "Clear Cache Folder?" : "Move to Recycle Bin?";
    
    if (isCleanup) {
        elements.modalMessage.innerHTML = `Are you sure you want to empty the contents of:<br><strong style="color:var(--text-primary); word-break:break-all;">${path}</strong>?`;
        elements.modalWarningText.textContent = "Warning: Safe folders only, but active cache files currently in use by applications will be skipped.";
        elements.btnModalConfirm.textContent = "Clear Items";
    } else {
        elements.modalMessage.innerHTML = `Are you sure you want to recycle:<br><strong style="color:var(--text-primary); word-break:break-all;">${path}</strong>?`;
        elements.modalWarningText.textContent = "Note: Items will be sent to the system Recycle Bin. You can restore them from there if needed.";
        elements.btnModalConfirm.textContent = "Recycle Item";
    }
    
    elements.confirmModal.style.display = 'flex';
}

function hideModal() {
    elements.confirmModal.style.display = 'none';
    deleteTarget = null;
    deleteCallback = null;
}

async function confirmModalAction() {
    if (!deleteTarget) return;
    
    const target = deleteTarget;
    const callback = deleteCallback;
    
    hideModal();
    addLog(`Recycling item: ${target}...`, "system");
    
    try {
        const response = await fetch('/api/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: target, permanent: false })
        });
        const data = await response.json();
        
        if (data.success) {
            addLog(`Successfully recycled: ${target}`, "system");
            if (callback) callback();
            
            // Recheck capacity stats
            checkStatus();
        } else {
            addLog(`Failed to delete: ${data.message}`, "error");
            alert(`Delete failed: ${data.message}`);
        }
    } catch (e) {
        addLog(`Network error during deletion: ${e.message}`, "error");
    }
}
