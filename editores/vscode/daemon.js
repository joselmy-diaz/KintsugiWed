// Conexión con el demonio de Kintsugi (kintsugid) desde VS Code:
// barra de estado, panel con scripts y módulos, y ayuda al pasar el ratón por
// un módulo conectado o importado (!# connect / !# import ... in nombre).
//
// Protocolo: una línea por petición y una línea JSON por respuesta, en orden
// (docs/implementation/vm-demonio.md). `hello` y `modules` no piden
// autorización; `status` pide la de ver (polkit, una vez por conexión), y
// con ella `module_get` lee los datos de un módulo (nunca llama funciones).
const vscode = require('vscode');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// --- Cliente -----------------------------------------------------------------

function socketPath() {
    const configured = vscode.workspace.getConfiguration('kintsugi').get('daemon.socket');
    return configured || process.env.KINTSUGI_SOCKET || '/run/kintsugi/kintsugi.sock';
}

class DaemonClient {
    constructor() {
        this.socket = null;
        this.buffer = '';
        this.waiting = [];          // [{resolve, timer}] en el orden de las peticiones
        this.authorized = false;    // la conexión pasó la autorización de ver
        this.connecting = null;
    }

    connect() {
        if (this.socket) return Promise.resolve();
        if (this.connecting) return this.connecting;
        this.connecting = new Promise((resolve, reject) => {
            const socket = net.createConnection(socketPath());
            socket.setEncoding('utf8');
            socket.once('connect', () => {
                this.socket = socket;
                this.connecting = null;
                resolve();
            });
            socket.on('data', chunk => this.receive(chunk));
            socket.on('error', err => {
                this.connecting = null;
                this.drop();
                reject(err);
            });
            socket.on('close', () => this.drop());
        });
        return this.connecting;
    }

    drop() {
        if (this.socket) this.socket.destroy();
        this.socket = null;
        this.buffer = '';
        this.authorized = false;
        for (const w of this.waiting.splice(0)) {
            clearTimeout(w.timer);
            w.resolve({ ok: false, code: 'closed', error: 'the daemon closed the connection' });
        }
    }

    receive(chunk) {
        this.buffer += chunk;
        let nl;
        while ((nl = this.buffer.indexOf('\n')) >= 0) {
            const line = this.buffer.slice(0, nl);
            this.buffer = this.buffer.slice(nl + 1);
            const w = this.waiting.shift();
            if (!w) continue;
            clearTimeout(w.timer);
            try { w.resolve(JSON.parse(line)); }
            catch { w.resolve({ ok: false, code: 'bad_reply', error: 'the daemon sent something that is not JSON' }); }
        }
    }

    // Respuesta del demonio, o {ok:false, code:'offline'} si no está en marcha.
    async request(line, timeoutMs = 5000) {
        try { await this.connect(); }
        catch (err) { return { ok: false, code: 'offline', error: err.code === 'ENOENT' ? 'the daemon is not running' : err.message }; }
        return new Promise(resolve => {
            const w = { resolve };
            // Sin respuesta a tiempo, las siguientes quedarían desfasadas: se cierra.
            w.timer = setTimeout(() => {
                const i = this.waiting.indexOf(w);
                if (i >= 0) this.waiting.splice(i, 1);
                resolve({ ok: false, code: 'timeout', error: 'the daemon did not answer' });
                this.drop();
            }, timeoutMs);
            this.waiting.push(w);
            this.socket.write(line.replace(/\n/g, ' ') + '\n');
        });
    }

    // Pide la autorización de ver (la primera vez puede abrir el diálogo de polkit).
    async status() {
        const r = await this.request('status', 120000);
        if (r.ok) this.authorized = true;
        return r;
    }

    dispose() { this.drop(); }
}

// --- Módulos que usa un documento ---------------------------------------------

// Directivas `!# connect "X" in a` e `!# import "X" in a` del documento y de
// los project.pz de sus carpetas (hasta la que tiene .git o la personal).
function moduleBindings(document) {
    const found = new Map();
    const scan = (text, dir, fromProject) => {
        const re = /^\s*!#\s*(connect|conectar|import)\s+"([^"]+)"\s+in\s+([A-Za-z_]\w*)/gm;
        let m;
        while ((m = re.exec(text))) {
            const kind = m[1] === 'import' ? 'import' : 'connect';
            const target = m[2];
            const file = /\.pz$/.test(target) ? path.resolve(dir, target) : null;
            const name = file ? path.basename(file, '.pz') : target;
            if (!found.has(m[3])) found.set(m[3], { alias: m[3], kind, target, file, name, fromProject });
        }
    };
    const docDir = path.dirname(document.uri.fsPath);
    scan(document.getText(), docDir, null);
    const home = process.env.HOME || '/';
    for (let dir = docDir; ; dir = path.dirname(dir)) {
        for (const p of ['project.pz', 'proyecto.pz']) {
            const f = path.join(dir, p);
            if (f !== document.uri.fsPath && fs.existsSync(f)) {
                try { scan(fs.readFileSync(f, 'utf8'), dir, f); } catch { /* sin leer: se ignora */ }
            }
        }
        if (fs.existsSync(path.join(dir, '.git')) || dir === home || dir === path.dirname(dir)) break;
    }
    return found;
}

// Lo que dice el .pz de un módulo: exportados, firmas y el comentario de encima.
function readModuleFile(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
    const lines = text.split('\n');
    const exportLine = /^\s*!#\s*export\s+(.+)$/m.exec(text);
    const exports = exportLine ? exportLine[1].split(',').map(s => s.trim()).filter(Boolean) : null;
    const members = {};
    lines.forEach((line, i) => {
        let m = /^\s*function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/.exec(line);
        let kind = 'function';
        if (!m) { m = /^\s*(?:var|let|const)\s+([A-Za-z_]\w*)\s*(?:=\s*(.*?);?\s*)?$/.exec(line); kind = 'variable'; }
        if (!m || members[m[1]]) return;
        const doc = [];
        for (let j = i - 1; j >= 0 && /^\s*\/\//.test(lines[j]); j--) doc.unshift(lines[j].replace(/^\s*\/\/\s?/, ''));
        members[m[1]] = { kind, signature: kind === 'function' ? `function ${m[1]}(${m[2].trim()})` : line.trim(), doc: doc.join('\n'), line: i };
    });
    const sha256 = crypto.createHash('sha256').update(text).digest('hex');
    return { exports, members, sha256, module: /^\s*!#\s*module\b/m.test(text) };
}

function jsonPreview(value, max = 1200) {
    let text = JSON.stringify(value, null, 2);
    if (text === undefined) text = String(value);
    return text.length > max ? text.slice(0, max) + '\n…' : text;
}

// --- Ayuda al pasar el ratón ---------------------------------------------------

function makeHover(client, getModules) {
    return {
        async provideHover(document, position) {
            const range = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?/);
            if (!range) return undefined;
            const word = document.getText(range);
            // Sobre "a.b": si el ratón está en "a", se habla del módulo entero.
            const dot = word.indexOf('.');
            const onAlias = dot < 0 || position.character < range.start.character + dot;
            const alias = dot < 0 ? word : word.slice(0, dot);
            const member = onAlias ? null : word.slice(dot + 1);

            const binding = moduleBindings(document).get(alias);
            if (!binding) return undefined;
            const info = binding.file ? readModuleFile(binding.file) : null;
            const md = new vscode.MarkdownString();
            md.supportThemeIcons = true;

            const where = binding.file ? vscode.workspace.asRelativePath(binding.file) : `"${binding.target}"`;
            const how = binding.kind === 'connect' ? 'daemon module' : 'imported file (a copy in this program)';
            md.appendMarkdown(`**${alias}** — ${how}: \`${where}\``);
            if (binding.fromProject) md.appendMarkdown(` (from \`${vscode.workspace.asRelativePath(binding.fromProject)}\`)`);
            md.appendMarkdown('\n\n');

            if (member) {
                const m = info && info.members[member];
                if (m) {
                    md.appendCodeblock(m.signature, 'kintsugi');
                    if (m.doc) md.appendMarkdown(m.doc.replace(/\n/g, '  \n') + '\n\n');
                } else if (info) {
                    md.appendMarkdown(`$(warning) \`${member}\` is not defined in ${where}\n\n`);
                }
                if (info && info.exports && !info.exports.includes(member)) {
                    md.appendMarkdown(`$(error) \`${member}\` is not exported: add it to \`!# export\`\n\n`);
                }
            } else if (info) {
                const names = info.exports || Object.keys(info.members);
                const list = names.map(n => {
                    const m = info.members[n];
                    return m ? (m.kind === 'function' ? `\`${m.signature.replace(/^function /, '')}\`` : `\`${n}\``) : `\`${n}\``;
                });
                if (list.length) md.appendMarkdown(`Exports: ${list.join(', ')}\n\n`);
            }

            if (binding.kind !== 'connect') return new vscode.Hover(md, range);

            // Lo que dice el demonio
            const modules = await getModules();
            if (!modules.ok) {
                md.appendMarkdown(`$(debug-disconnect) Daemon: ${modules.error}\n`);
                return new vscode.Hover(md, range);
            }
            const live = modules.modules.find(x => x.name === binding.name);
            if (!live) {
                md.appendMarkdown(`$(circle-slash) Not installed in the daemon` +
                    (binding.file ? `: \`kintsugictl install ${where}\`` : '') + '\n');
                return new vscode.Hover(md, range);
            }
            md.appendMarkdown(`$(server) **${live.state}** in the daemon · ${live.calls} calls\n\n`);
            if (info && live.sha256 && live.sha256 !== info.sha256) {
                md.appendMarkdown(`$(warning) The file changed after it was installed: the daemon runs the old version. ` +
                    `Update it with \`kintsugictl install ${where}\`\n\n`);
            }
            const variable = member && (!info || !info.members[member] || info.members[member].kind === 'variable');
            if (variable && live.exports.includes(member)) {
                if (!client.authorized) {
                    md.appendMarkdown(`$(lock) Run **Kintsugi: Show daemon** (once per session) to see its value\n`);
                } else {
                    const r = await client.request(`module_get ${binding.name} ${member}`, 3000);
                    if (r.ok) md.appendCodeblock(jsonPreview(r.value), 'json');
                    else md.appendMarkdown(`$(error) ${r.error}\n`);
                }
            }
            return new vscode.Hover(md, range);
        },
    };
}

// --- Panel ---------------------------------------------------------------------

function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function duration(seconds) {
    if (seconds == null) return '';
    if (seconds < 60) return `${seconds} s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
    return `${Math.floor(seconds / 3600)} h ${Math.floor(seconds % 3600 / 60)} min`;
}

// Archivos del espacio de trabajo que son módulos instalados (por nombre y sha256).
function workspaceModuleFiles() {
    const result = {};
    for (const doc of vscode.workspace.textDocuments) {
        if (doc.languageId !== 'kintsugi') continue;
        for (const b of moduleBindings(doc).values()) {
            if (b.kind === 'connect' && b.file && !result[b.name]) result[b.name] = b.file;
        }
    }
    return result;
}

async function collect(client) {
    const hello = await client.request('hello');
    if (!hello.ok) return { offline: true, error: hello.error };
    const status = await client.status();
    const modules = await client.request('modules');
    const values = {};
    if (status.ok && modules.ok) {
        for (const m of modules.modules) {
            if (m.state !== 'serving') continue;
            values[m.name] = {};
            for (const e of m.exports) {
                const r = await client.request(`module_get ${m.name} ${e}`, 3000);
                if (r.ok) values[m.name][e] = { value: r.value };
                else if (r.code !== 'not_variable') values[m.name][e] = { error: r.error };
            }
        }
    }
    return { hello, status, modules, values, files: workspaceModuleFiles() };
}

function renderPanel(data) {
    const style = `
        body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 0 16px 16px; }
        h2 { font-size: 1.1em; margin-top: 1.6em; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 4px; }
        table { border-collapse: collapse; width: 100%; }
        th, td { text-align: left; padding: 4px 10px 4px 0; vertical-align: top; }
        th { color: var(--vscode-descriptionForeground); font-weight: normal; }
        code, pre { font-family: var(--vscode-editor-font-family); }
        pre { background: var(--vscode-textCodeBlock-background); padding: 6px 8px; margin: 2px 0 8px; max-height: 240px; overflow: auto; }
        .muted { color: var(--vscode-descriptionForeground); }
        .ok { color: var(--vscode-testing-iconPassed); } .bad { color: var(--vscode-errorForeground); }
        .warn { color: var(--vscode-editorWarning-foreground); }
        button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 0; padding: 4px 12px; cursor: pointer; }
        .card { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 8px 12px; margin: 8px 0; }`;
    const head = `<!DOCTYPE html><html><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
        <style>${style}</style></head><body>
        <p><button onClick="acquireVsCodeApi().postMessage('refresh')">Refresh</button>
        <span class="muted">&nbsp; socket <code>${escapeHtml(socketPath())}</code></span></p>`;
    if (data.offline) {
        return head + `<h2>Daemon</h2><p class="bad">${escapeHtml(data.error)}</p>
            <p class="muted">Start it with <code>dinitctl start kintsugi</code> (or set <code>kintsugi.daemon.socket</code>).</p></body></html>`;
    }
    let html = head;
    const s = data.status;
    html += `<h2>Daemon</h2><p><span class="ok">●</span> running · PID ${data.hello.pid}`;
    if (s.ok) html += ` · up ${duration(s.uptime_s)} · ${s.keys} global keys`;
    html += '</p>';
    if (!s.ok) {
        html += `<p class="warn">${escapeHtml(s.error)}</p><p class="muted">Without the authorization to see (polkit) only the modules are shown, without their data.</p>`;
    } else {
        html += '<h2>Scripts</h2><table><tr><th>Name</th><th>State</th><th>Up</th><th>Restarts</th><th></th></tr>';
        for (const sc of s.scripts) {
            const cls = sc.state === 'running' || sc.state === 'serving' ? 'ok' : sc.state === 'failed' ? 'bad' : 'muted';
            html += `<tr><td><code>${escapeHtml(sc.name)}</code></td><td class="${cls}">${escapeHtml(sc.state)}</td>
                <td>${duration(sc.uptime_s)}</td><td>${sc.restarts ?? ''}</td>
                <td class="muted">${sc.module ? 'module' : ''}${sc.error ? ' ' + escapeHtml(sc.error) : ''}</td></tr>`;
        }
        if (!s.scripts.length) html += '<tr><td colspan="5" class="muted">No installed scripts</td></tr>';
        html += '</table>';
        if (s.connections && s.connections.length) {
            html += '<h2>Programs connected now</h2><table><tr><th>PID</th><th>Script</th></tr>';
            for (const c of s.connections) html += `<tr><td>${escapeHtml(c.pid ?? '')}</td><td><code>${escapeHtml(c.script ?? c.name ?? '')}</code></td></tr>`;
            html += '</table>';
        }
    }
    html += '<h2>Modules</h2>';
    const mods = data.modules.ok ? data.modules.modules : [];
    if (!mods.length) html += '<p class="muted">No modules installed (<code>!# module</code> + <code>kintsugictl install</code>).</p>';
    for (const m of mods) {
        html += `<div class="card"><b><code>${escapeHtml(m.name)}</code></b> · <span class="${m.state === 'serving' ? 'ok' : 'bad'}">${escapeHtml(m.state)}</span> · ${m.calls} calls`;
        const file = data.files[m.name];
        if (file) {
            const info = readModuleFile(file);
            const rel = vscode.workspace.asRelativePath(file);
            if (info && info.sha256 !== m.sha256) html += `<br><span class="warn">⚠ ${escapeHtml(rel)} changed after it was installed: <code>kintsugictl install ${escapeHtml(rel)}</code></span>`;
            else html += ` · <span class="muted">${escapeHtml(rel)}</span>`;
        }
        const vals = data.values[m.name] || {};
        for (const e of m.exports) {
            const v = vals[e];
            if (!v) html += `<div><code>${escapeHtml(e)}</code> <span class="muted">${s.ok ? 'function' : ''}</span></div>`;
            else if (v.error) html += `<div><code>${escapeHtml(e)}</code> <span class="bad">${escapeHtml(v.error)}</span></div>`;
            else html += `<div><code>${escapeHtml(e)}</code></div><pre>${escapeHtml(jsonPreview(v.value, 4000))}</pre>`;
        }
        html += '</div>';
    }
    return html + `<p class="muted">Refreshes every few seconds while it is visible.</p></body></html>`;
}

// --- Activación ----------------------------------------------------------------

function activateDaemon(context) {
    const client = new DaemonClient();
    let panel = null;
    let refreshTimer = null;

    // `modules` se pide como mucho una vez por segundo (hover y barra de estado).
    let cached = null, cachedAt = 0;
    async function getModules() {
        if (cached && Date.now() - cachedAt < 1000) return cached;
        cached = await client.request('modules');
        cachedAt = Date.now();
        return cached;
    }

    const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    bar.command = 'kintsugi.showDaemon';
    async function updateBar() {
        const r = await getModules();
        if (r.ok) {
            const serving = r.modules.filter(m => m.state === 'serving').length;
            bar.text = `$(server) Kintsugi`;
            bar.tooltip = `Kintsugi daemon running · ${r.modules.length} modules (${serving} serving)\nClick to see scripts and modules`;
            bar.backgroundColor = undefined;
        } else {
            bar.text = `$(debug-disconnect) Kintsugi`;
            bar.tooltip = `Kintsugi daemon: ${r.error}`;
        }
        bar.show();
    }

    async function refreshPanel() {
        if (!panel) return;
        const data = await collect(client);
        if (panel) panel.webview.html = renderPanel(data);
    }

    function showPanel() {
        if (panel) { panel.reveal(); refreshPanel(); return; }
        panel = vscode.window.createWebviewPanel('kintsugiDaemon', 'Kintsugi daemon', vscode.ViewColumn.Beside,
            { enableScripts: true, retainContextWhenHidden: false });
        panel.webview.html = '<p style="padding:16px">Connecting to the daemon… (it may ask for your password)</p>';
        panel.webview.onDidReceiveMessage(msg => { if (msg === 'refresh') refreshPanel(); });
        panel.onDidDispose(() => { panel = null; clearInterval(refreshTimer); });
        const seconds = vscode.workspace.getConfiguration('kintsugi').get('daemon.refreshSeconds') || 3;
        refreshTimer = setInterval(() => { if (panel && panel.visible) refreshPanel(); }, seconds * 1000);
        refreshPanel();
    }

    const barTimer = setInterval(updateBar, 5000);
    updateBar();

    context.subscriptions.push(
        bar, client,
        { dispose: () => { clearInterval(barTimer); clearInterval(refreshTimer); } },
        vscode.commands.registerCommand('kintsugi.showDaemon', showPanel),
        vscode.languages.registerHoverProvider('kintsugi', makeHover(client, getModules)),
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('kintsugi.daemon')) { client.drop(); cached = null; updateBar(); }
        }),
    );
}

module.exports = { activateDaemon, DaemonClient, moduleBindings, readModuleFile, renderPanel };
