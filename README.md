# AeroSpace Disk Space Analyzer & Cleanup

A lightweight, high-performance, and beautiful glassmorphic desktop utility to analyze disk usage on Windows and safely clean up storage.

![Disk Space Analyzer Screen](https://raw.githubusercontent.com/Hoaggie78/aerospace-disk-analyzer/master/verify_disk_analyzer_1784149571961.webp)

## Features

- ⚡ **High Performance Engine**: Implemented in Python using `os.scandir` in a queue-based non-recursive layout to index files rapidly.
- 🔗 **Circular Reference Protections**: Automatically bypasses directory junctions, symlinks, and reparse points to prevent double-counting storage or running into infinite loops.
- 📁 **Dynamic Folder Tree**: Expandable directory tree representation that fetches subdirectories on-demand for lightning-fast loads.
- 🗺️ **Interactive Treemap**: A responsive, zoomable, flex-proportional space map block layout, colored by size intensity.
- 🔍 **File Finder**: Lists the top 50 largest files on disk with instant search/filtering.
- 🧹 **Quick System Cleanups**: Safely empty the Recycle Bin or delete User Temp files, System Temp files, and Windows Update logs with built-in access permission overrides.
- 🛡️ **Recycle Bin Integration**: Safe file deletion that utilizes the native Windows shell API, moving files to the Recycle Bin rather than permanently deleting them. Blocks deletion of core OS folders (`C:\Windows`, etc.) for safety.

## Getting Started

### Prerequisites

- Python 3.7 or higher installed.

### Running the Analyzer

1. Clone or download this repository.
2. Open your terminal (PowerShell/Command Prompt) in the project folder and run:
   ```bash
   python disk_analyzer.py
   ```
3. A local server will start, and the tool will automatically launch in your default web browser at `http://127.0.0.1:8888`.
4. Enter the drive or folder path you wish to scan (default is `C:\`) and click **Start Analysis**.

## Technologies Used

- **Backend**: Python 3, ThreadingHTTPServer, subprocess, socket
- **Frontend**: HTML5, Vanilla JavaScript (ES6+), Vanilla CSS (Glassmorphism & Flexbox-based sizing)
