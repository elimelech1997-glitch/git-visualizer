import * as vscode from 'vscode';
import { exec } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';

const execAsync = promisify(exec);

function findGitRepo(startPath: string): string {
    if (fs.existsSync(path.join(startPath, '.git'))) {
        return startPath;
    }
    const items = fs.readdirSync(startPath, { withFileTypes: true });
    for (const item of items) {
        if (item.isDirectory() && item.name !== 'node_modules' && !item.name.startsWith('.')) {
            const subPath = path.join(startPath, item.name);
            if (fs.existsSync(path.join(subPath, '.git'))) {
                return subPath;
            }
        }
    }
    return startPath;
}

export function activate(context: vscode.ExtensionContext) {
    let disposable = vscode.commands.registerCommand('git-visualizer.helloWorld', async () => {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) {
            vscode.window.showErrorMessage('נא לפתוח תיקיית פרויקט.');
            return;
        }

        const rootPath = findGitRepo(workspaceFolders[0].uri.fsPath);

        const panel = vscode.window.createWebviewPanel(
            'gitVisualizer',
            'Git Visual Graph',
            vscode.ViewColumn.One,
            { enableScripts: true }
        );

        panel.webview.html = `<body style="background:#1e1e1e;color:#fff;font-family:sans-serif;padding:20px;"><h2>טוען גרף Git...</h2></body>`;

        try {
            const gitData = await getGitHistory(rootPath);
            panel.webview.html = getWebviewContent(gitData, path.basename(rootPath));

            panel.webview.onDidReceiveMessage(async (message) => {
                if (message.command === 'getCommitFiles') {
                    const files = await getCommitFiles(rootPath, message.hash);
                    panel.webview.postMessage({ command: 'showCommitFiles', hash: message.hash, files });
                }
            });
        } catch (error: any) {
            panel.webview.html = `<body style="background:#1e1e1e;color:#f48771;font-family:sans-serif;padding:20px;"><h2>לא נמצא מאגר Git בתיקייה זו</h2><p>${error.message}</p></body>`;
        }
    });

    context.subscriptions.push(disposable);
}

async function getGitHistory(cwd: string) {
    const format = '%H|%h|%P|%an|%ad|%d|%s';
    const { stdout } = await execAsync(`git log --all --date=short --pretty=format:"${format}" -n 100`, { cwd });

    if (!stdout.trim()) {
        return [];
    }

    return stdout.trim().split('\n').map(line => {
        const [fullHash, shortHash, parents, author, date, refs, ...subjectParts] = line.split('|');
        return {
            fullHash,
            shortHash,
            parents: parents ? parents.split(' ') : [],
            author,
            date,
            refs: refs ? refs.replace(/[()]/g, '').trim() : '',
            subject: subjectParts.join('|')
        };
    });
}

async function getCommitFiles(cwd: string, hash: string): Promise<string[]> {
    try {
        const { stdout } = await execAsync(`git show --pretty="" --name-status ${hash}`, { cwd });
        return stdout.trim().split('\n').filter(Boolean);
    } catch {
        return ['אין קבצים להצגה'];
    }
}

function getWebviewContent(commits: any[], repoName: string) {
    const commitsJson = JSON.stringify(commits);
    return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
    <meta charset="UTF-8">
    <style>
        body { font-family: 'Segoe UI', Tahoma, sans-serif; background-color: #1e1e1e; color: #d4d4d4; margin: 0; padding: 20px; }
        .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; border-bottom: 1px solid #333; padding-bottom: 15px; }
        .search-box { padding: 8px 12px; width: 280px; border-radius: 6px; border: 1px solid #444; background: #252526; color: #fff; font-size: 14px; }
        .container { display: flex; gap: 20px; }
        .graph-list { flex: 2; display: flex; flex-direction: column; position: relative; }
        .commit-row { display: flex; align-items: center; cursor: pointer; padding: 6px 10px; border-radius: 6px; transition: 0.15s; }
        .commit-row:hover { background: #2a2d2e; }
        .graph-node { width: 40px; display: flex; flex-direction: column; align-items: center; position: relative; align-self: stretch; }
        .line { width: 2px; background: #007acc; flex: 1; }
        .dot { width: 12px; height: 12px; border-radius: 50%; background: #007acc; border: 2px solid #fff; z-index: 2; }
        .dot.merge { background: #c586c0; width: 14px; height: 14px; }
        .commit-card { flex: 1; background: #252526; border: 1px solid #333; border-radius: 6px; padding: 10px 14px; display: flex; justify-content: space-between; align-items: center; }
        .commit-subject { font-weight: bold; font-size: 14px; color: #fff; }
        .commit-meta { font-size: 12px; color: #858585; margin-top: 4px; }
        .badge { background: #0e639c; color: #fff; padding: 2px 8px; border-radius: 10px; font-size: 11px; margin-left: 8px; }
        .hash { font-family: monospace; background: #333; padding: 3px 7px; border-radius: 4px; color: #ce9178; }
        .details-panel { flex: 1; background: #252526; border: 1px solid #333; border-radius: 6px; padding: 16px; height: fit-content; position: sticky; top: 20px; }
        .file-item { font-family: monospace; font-size: 13px; padding: 6px; border-bottom: 1px solid #333; direction: ltr; text-align: left; }
    </style>
</head>
<body>
    <div class="header">
        <div>
            <h2 style="margin:0;">Git Visual Graph 🌳 - <span style="color:#4ec9b0;">${repoName}</span></h2>
            <span style="font-size:13px;color:#9cdcfe;">קומיטים מוצגים: <b id="count">${commits.length}</b></span>
        </div>
        <input type="text" id="searchInput" class="search-box" placeholder="חיפוש לפי הודעה, מפתח או Hash..." onkeyup="filterCommits()" />
    </div>

    <div class="container">
        <div class="graph-list" id="commitList"></div>
        <div class="details-panel" id="detailsPanel">
            <h3 style="margin-top:0; color:#4ec9b0;">פרטי קומיט</h3>
            <p style="color:#858585;">לחץ על קומיט בגרף כדי לצפות בקבצים שהשתנו.</p>
        </div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();
        const allCommits = ${commitsJson};

        function renderCommits(list) {
            const container = document.getElementById('commitList');
            document.getElementById('count').innerText = list.length;
            container.innerHTML = '';

            list.forEach((c, index) => {
                const isMerge = c.parents.length > 1;
                const row = document.createElement('div');
                row.className = 'commit-row';
                row.onclick = () => selectCommit(c);

                const refsHtml = c.refs ? \`<span class="badge">\${c.refs}</span>\` : '';
                row.innerHTML = \`
                    <div class="graph-node">
                        <div class="line" style="visibility:\${index === 0 ? 'hidden' : 'visible'}"></div>
                        <div class="dot \${isMerge ? 'merge' : ''}"></div>
                        <div class="line" style="visibility:\${index === list.length - 1 ? 'hidden' : 'visible'}"></div>
                    </div>
                    <div class="commit-card">
                        <div>
                            <div>\${refsHtml}<span class="commit-subject">\${c.subject}</span></div>
                            <div class="commit-meta">👤 \${c.author} | 📅 \${c.date} \${isMerge ? '| 🔀 Merge' : ''}</div>
                        </div>
                        <div class="hash">\${c.shortHash}</div>
                    </div>
                \`;
                container.appendChild(row);
            });
        }

        function filterCommits() {
            const q = document.getElementById('searchInput').value.toLowerCase();
            const filtered = allCommits.filter(c => 
                c.subject.toLowerCase().includes(q) || 
                c.author.toLowerCase().includes(q) || 
                c.shortHash.toLowerCase().includes(q) ||
                c.refs.toLowerCase().includes(q)
            );
            renderCommits(filtered);
        }

        function selectCommit(commit) {
            const panel = document.getElementById('detailsPanel');
            panel.innerHTML = \`
                <h3 style="margin-top:0; color:#4ec9b0;">\${commit.subject}</h3>
                <p><b>מזהה מלא:</b> <span class="hash">\${commit.fullHash}</span></p>
                <p><b>מחבר:</b> \${commit.author}</p>
                <p><b>תאריך:</b> \${commit.date}</p>
                <hr style="border-color:#333;">
                <h4>קבצים שהשתנו:</h4>
                <div id="filesList">טוען קבצים...</div>
            \`;
            vscode.postMessage({ command: 'getCommitFiles', hash: commit.fullHash });
        }

        window.addEventListener('message', event => {
            const message = event.data;
            if (message.command === 'showCommitFiles') {
                const filesList = document.getElementById('filesList');
                filesList.innerHTML = message.files.map(f => \`<div class="file-item">\${f}</div>\`).join('');
            }
        });

        renderCommits(allCommits);
    </script>
</body>
</html>`;
}

export function deactivate() { }
