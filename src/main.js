import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { parseMarkdown, formatDate } from './utils.js';
import { SemanticGraph } from './graph.js';

// ─── STATE MANAGEMENT ───
let settings = {
  target_folder: '',
  summary_engine: 'disabled',
  ollama_model: 'llama3.2',
  api_key: ''
};

let activeNotePath = null;
let activeNoteName = null;
let workspaceFiles = [];
let metadataDb = { clips: [] }; // Persistent clip database stored in .archivist_metadata.json
let currentMode = 'preview'; // 'preview' or 'edit'

// AI Category Anchors (Seeding semantic targets)
const CATEGORY_ANCHORS = [
  {
    category: 'Coding',
    textAnchor: 'programming source code block, git bash commands, syntax definition, compiler runtime error log, database query SQL, HTML CSS Javascript Rust C++ Python coding'
  },
  {
    category: 'Research',
    textAnchor: 'http url link website page bookmark, academic scientific papers citation, news articles reading, facts study economics documentation search reference'
  },
  {
    category: 'Inbox',
    textAnchor: 'random shopping lists notes, reminders, thoughts, phone numbers address email, quick clipboard entry unsorted context'
  }
];

// Initialize worker
const aiWorker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let isWorkerReady = false;

// Initialize graph
let graph = null;

// ─── DOM ELEMENTS ───
const btnSelectFolder = document.getElementById('btnSelectFolder');
const lblFolderName = document.getElementById('lblFolderName');
const btnOpenExplorer = document.getElementById('btnOpenExplorer');
const fileList = document.getElementById('fileList');

const btnToggleMonitor = document.getElementById('btnToggleMonitor');
const statusDot = document.getElementById('statusDot');
const lblStatus = document.getElementById('lblStatus');
const btnOpenSettings = document.getElementById('btnOpenSettings');

const tabNotes = document.getElementById('tabNotes');
const tabGraph = document.getElementById('tabGraph');
const txtSearch = document.getElementById('txtSearch');

const paneNotes = document.getElementById('paneNotes');
const paneGraph = document.getElementById('paneGraph');

const lblActiveNoteName = document.getElementById('lblActiveNoteName');
const modeSwitch = document.getElementById('modeSwitch');
const btnExportPDF = document.getElementById('btnExportPDF');
const mdPreview = document.getElementById('mdPreview');
const txtEditor = document.getElementById('txtEditor');

// Settings Modal elements
const settingsModal = document.getElementById('settingsModal');
const btnCloseSettings = document.getElementById('btnCloseSettings');
const btnSaveSettings = document.getElementById('btnSaveSettings');
const txtSettingFolder = document.getElementById('txtSettingFolder');
const btnSettingSelectFolder = document.getElementById('btnSettingSelectFolder');
const selectAIEngine = document.getElementById('selectAIEngine');
const groupOllamaConfig = document.getElementById('groupOllamaConfig');
const groupApiConfig = document.getElementById('groupApiConfig');
const groupWasmStatus = document.getElementById('groupWasmStatus');
const wasmStatusText = document.getElementById('wasmStatusText');
const wasmProgressContainer = document.getElementById('wasmProgressContainer');
const wasmProgressBar = document.getElementById('wasmProgressBar');
const txtOllamaModel = document.getElementById('txtOllamaModel');
const txtApiKey = document.getElementById('txtApiKey');

// ─── APPLICATION INITIALIZATION ───
async function init() {
  // 1. Load Settings from Tauri backend
  settings = await invoke('load_settings');
  updateSettingsUI();

  // 2. Initialize Canvas Graph
  const canvas = document.getElementById('graphCanvas');
  graph = new SemanticGraph(canvas, (node) => {
    // Switch to notes tab and open corresponding file
    tabNotes.click();
    openNote(node.filePath);
  });

  // 3. Initialize background clipboard state
  const isPaused = await invoke('is_monitoring_paused');
  updateMonitorToggleUI(isPaused);

  // 4. Initialize AI Worker
  aiWorker.postMessage({ type: 'init' });

  // 5. Load workspace if path is configured
  if (settings.target_folder) {
    await loadWorkspace();
  }

  setupEventListeners();
}

// ─── EVENT HANDLERS ───
function setupEventListeners() {
  // Folder picker
  btnSelectFolder.addEventListener('click', chooseFolder);
  btnSettingSelectFolder.addEventListener('click', chooseFolder);

  // Explorer button
  btnOpenExplorer.addEventListener('click', () => {
    if (settings.target_folder) {
      invoke('open_in_explorer', { path: settings.target_folder });
    }
  });

  // Sidebar monitor toggle
  btnToggleMonitor.addEventListener('click', async () => {
    const isPaused = await invoke('is_monitoring_paused');
    const newState = !isPaused;
    await invoke('toggle_monitoring', { paused: newState });
    updateMonitorToggleUI(newState);
  });

  // Settings Modal toggles
  btnOpenSettings.addEventListener('click', () => {
    updateSettingsUI();
    settingsModal.classList.add('active');
  });
  btnCloseSettings.addEventListener('click', () => settingsModal.classList.remove('active'));
  btnSaveSettings.addEventListener('click', saveConfig);

  selectAIEngine.addEventListener('change', () => {
    toggleEngineSubgroups(selectAIEngine.value);
  });

  // Tabs layout
  tabNotes.addEventListener('click', () => {
    tabNotes.classList.add('active');
    tabGraph.classList.remove('active');
    paneNotes.classList.add('active');
    paneGraph.classList.remove('active');
    graph.stop();
  });

  tabGraph.addEventListener('click', () => {
    tabGraph.classList.add('active');
    tabNotes.classList.remove('active');
    paneGraph.classList.add('active');
    paneNotes.classList.remove('active');
    
    // Build and start simulation
    rebuildGraph();
    graph.start();
  });

  // Mode editor switch (Preview vs Source)
  modeSwitch.addEventListener('click', (e) => {
    if (!e.target.classList.contains('segment-btn')) return;
    document.querySelectorAll('#modeSwitch .segment-btn').forEach(btn => btn.classList.remove('active'));
    e.target.classList.add('active');
    
    const mode = e.target.getAttribute('data-mode');
    toggleEditorMode(mode);
  });

  // Textarea source edit change listener
  txtEditor.addEventListener('input', () => {
    if (activeNotePath) {
      invoke('write_markdown_file', { filePath: activeNotePath, content: txtEditor.value });
      // Update preview immediately behind the scenes
      mdPreview.innerHTML = parseMarkdown(txtEditor.value);
    }
  });

  // Search filter
  txtSearch.addEventListener('input', () => {
    filterFileList(txtSearch.value);
  });

  // Print PDF exporter
  btnExportPDF.addEventListener('click', printNoteToPDF);

  // Web Worker listener
  aiWorker.onmessage = handleWorkerMessage;

  // Listen to background clipboard triggers from Tauri Rust thread
  listen('new-clip', (event) => {
    handleNewClip(event.payload);
  });
}

// ─── CLIPBOARD LOGIC & AI CLASSIFICATION ───
async function handleNewClip(clipText) {
  if (!settings.target_folder) return;

  // If worker isn't initialized yet, append to Inbox.md directly as fallback
  if (!isWorkerReady) {
    await saveClipToNote('Inbox', clipText, null);
    return;
  }

  // Ask worker to categorize based on anchor embeddings
  const id = Date.now().toString();
  aiWorker.postMessage({
    type: 'categorize',
    id,
    payload: {
      text: clipText.substring(0, 1000), // chunk for embedding
      anchors: CATEGORY_ANCHORS
    }
  });

  // We temporarily cache the text to link it back once embedding completes
  pendingClips.set(id, clipText);
}

const pendingClips = new Map();

async function handleWorkerMessage(e) {
  const { type, id, payload } = e.data;

  if (type === 'progress') {
    // Model download progress
    isWorkerReady = false;
    wasmProgressContainer.style.display = 'block';
    wasmStatusText.textContent = `Downloading AI model: ${payload.file}...`;
    wasmProgressBar.style.style = `width: ${payload.progress}%`;
  } 
  
  else if (type === 'ready') {
    isWorkerReady = true;
    wasmProgressContainer.style.display = 'none';
    wasmStatusText.textContent = 'WebGPU model loaded and active in background.';
  } 
  
  else if (type === 'initialized') {
    isWorkerReady = true;
  } 
  
  else if (type === 'categorize_result') {
    const clipText = pendingClips.get(id);
    if (!clipText) return;
    pendingClips.delete(id);

    const { category, vector, score } = payload;
    await saveClipToNote(category, clipText, vector);
  }
}

async function saveClipToNote(category, clipText, vector) {
  const timestamp = Math.floor(Date.now() / 1000);
  const formattedTime = formatDate(timestamp);
  const fileName = `${category}.md`;
  const filePath = `${settings.target_folder}/${fileName}`;

  // 1. Generate elegant summary/title for clip heading
  let title = await generateClipTitle(clipText);

  // Detect if text is source code to place in syntax block
  const isCode = detectIsCode(clipText);
  const lang = isCode ? detectLanguage(clipText) : '';
  const markdownText = isCode 
    ? `\n\n### ${title} (${formattedTime})\n\`\`\`${lang}\n${clipText}\n\`\`\`\n`
    : `\n\n### ${title} (${formattedTime})\n> ${clipText.replace(/\n/g, '\n> ')}\n`;

  // 2. Append markdown to note file via Rust
  await invoke('append_markdown_file', { filePath, content: markdownText });

  // 3. Save clip metadata to index (.archivist_metadata.json) for graph rendering
  if (vector) {
    metadataDb.clips.push({
      id: `clip_${timestamp}_${Math.floor(Math.random()*1000)}`,
      label: title,
      excerpt: clipText.substring(0, 180),
      category,
      vector,
      timestamp,
      filePath
    });
    
    // Save metadata back to disk
    await saveMetadataFile();
  }

  // 4. Refresh workspace listing
  await loadWorkspace();

  // If the active note is the one we appended to, refresh viewport
  if (activeNotePath === filePath) {
    openNote(filePath);
  }
}

// ─── SMART TITLE GENERATORS ───
async function generateClipTitle(text) {
  const cleanText = text.trim();
  
  // 1. Check AI summary option
  if (settings.summary_engine === 'ollama' && settings.ollama_model) {
    try {
      const response = await fetch('http://localhost:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: settings.ollama_model,
          prompt: `You are a strict title generator. Summarize this clipboard text into a brief, high-level descriptive title (3-5 words maximum). Do NOT include quotes, do NOT explain, and respond ONLY with the title.\n\nText:\n${cleanText.substring(0, 400)}`,
          stream: false
        })
      });
      if (response.ok) {
        const json = await response.json();
        const title = json.response.trim().replace(/^["']|["']$/g, '');
        if (title && title.length < 50) return title;
      }
    } catch (_) {
      // Fallback on request fail
    }
  } 
  
  else if (settings.summary_engine === 'api' && settings.api_key) {
    try {
      // Connects to Groq by default for high-speed summaries
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${settings.api_key}`
        },
        body: JSON.stringify({
          model: 'llama3-8b-8192',
          messages: [{
            role: 'user',
            content: `Summarize this text into a 3-5 word title. Return ONLY the title:\n\n${cleanText.substring(0, 400)}`
          }],
          max_tokens: 15,
          temperature: 0.1
        })
      });
      if (response.ok) {
        const json = await response.json();
        const title = json.choices[0].message.content.trim().replace(/^["']|["']$/g, '');
        if (title) return title;
      }
    } catch (_) {
      // Fallback
    }
  }

  // 2. Local Regular Expression Heuristic (Fallback)
  // Is it a URL?
  if (/^(http|https):\/\/[^\s]+$/.test(cleanText)) {
    try {
      const url = new URL(cleanText);
      return `Link: ${url.hostname}${url.pathname.substring(0, 15)}`;
    } catch (_) {
      return 'Web Link';
    }
  }

  // Is it a code snippet?
  if (detectIsCode(cleanText)) {
    const matchFn = cleanText.match(/\b(fn|function|class|def|struct)\s+(\w+)/);
    if (matchFn) {
      return `Code: ${matchFn[1]} ${matchFn[2]}`;
    }
    return `Code Snippet (${detectLanguage(cleanText)})`;
  }

  // General text - extract first line or first few words
  const firstLine = cleanText.split('\n')[0].trim();
  if (firstLine.length > 5 && firstLine.length < 40) return firstLine;

  const words = cleanText.split(/\s+/).slice(0, 5).join(' ');
  return words.length < 35 ? words + '...' : words.substring(0, 35) + '...';
}

function detectIsCode(text) {
  const codeSignals = [
    /^(const|let|var|function|import|export|fn|pub|impl|struct|enum|using|namespace|public class)\b/,
    /[\{\}\[\]\(\);]{3,}/,
    /<\/?[a-z][\s\S]*>/i, // html
    /^\s*<\?php/,
    /^\s*def\s+\w+\(/, // python
    /^\s*git\s+(commit|add|push|checkout|clone|status)\b/, // git command
    /^\s*npm\s+(install|run|init)\b/
  ];
  return codeSignals.some(regex => regex.test(text));
}

function detectLanguage(text) {
  if (/<\/?[a-z]/i.test(text)) return 'html';
  if (/^\s*(const|let|var|function|import|export)\b/.test(text)) return 'javascript';
  if (/\b(fn|pub|impl|struct|use|enum)\b/.test(text)) return 'rust';
  if (/^\s*def\s+\w+\(/.test(text)) return 'python';
  if (/^\s*git\s+/.test(text)) return 'bash';
  if (/^\s*npm\s+/.test(text)) return 'bash';
  return 'txt';
}

// ─── FILE MANAGEMENT WORKSPACE ───
async function chooseFolder() {
  const folder = await invoke('select_folder');
  if (folder) {
    settings.target_folder = folder;
    txtSettingFolder.value = folder;
    lblFolderName.textContent = getFolderBasename(folder);
    btnOpenExplorer.removeAttribute('disabled');
    txtSearch.removeAttribute('disabled');
    
    // Save config immediately
    await invoke('save_settings', { settings });
    await loadWorkspace();
  }
}

function getFolderBasename(path) {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

async function loadWorkspace() {
  if (!settings.target_folder) return;

  lblFolderName.textContent = getFolderBasename(settings.target_folder);
  btnOpenExplorer.removeAttribute('disabled');
  txtSearch.removeAttribute('disabled');

  try {
    // 1. List markdown notes
    workspaceFiles = await invoke('list_markdown_files', { dirPath: settings.target_folder });
    renderFileList(workspaceFiles);

    // 2. Load .archivist_metadata.json
    const metadataPath = `${settings.target_folder}/.archivist_metadata.json`;
    try {
      const jsonStr = await invoke('read_markdown_file', { filePath: metadataPath });
      metadataDb = JSON.parse(jsonStr);
    } catch (_) {
      // If metadata file doesn't exist, start fresh
      metadataDb = { clips: [] };
      await saveMetadataFile();
    }
  } catch (error) {
    console.error('Failed to load workspace:', error);
  }
}

async function saveMetadataFile() {
  if (!settings.target_folder) return;
  const metadataPath = `${settings.target_folder}/.archivist_metadata.json`;
  await invoke('write_markdown_file', {
    filePath: metadataPath,
    content: JSON.stringify(metadataDb, null, 2)
  });
}

function renderFileList(files) {
  fileList.innerHTML = '';
  if (files.length === 0) {
    fileList.innerHTML = '<li class="file-list-empty">No notes in folder</li>';
    return;
  }

  files.forEach(file => {
    const li = document.createElement('li');
    li.className = `file-item ${activeNotePath === file.path ? 'active' : ''}`;
    
    const nameEl = document.createElement('span');
    nameEl.className = 'file-name';
    nameEl.textContent = file.name;
    
    const excerptEl = document.createElement('span');
    excerptEl.className = 'file-excerpt';
    excerptEl.textContent = file.excerpt || 'No content...';

    li.appendChild(nameEl);
    li.appendChild(excerptEl);

    li.addEventListener('click', () => openNote(file.path));
    fileList.appendChild(li);
  });
}

function filterFileList(query) {
  const q = query.toLowerCase().trim();
  if (!q) {
    renderFileList(workspaceFiles);
    return;
  }
  const filtered = workspaceFiles.filter(f => 
    f.name.toLowerCase().includes(q) || 
    f.excerpt.toLowerCase().includes(q)
  );
  renderFileList(filtered);
}

// ─── NOTE WORKSPACE ACTIONS ───
async function openNote(filePath) {
  activeNotePath = filePath;
  activeNoteName = filePath.split(/[/\\]/).pop();

  lblActiveNoteName.textContent = activeNoteName;
  btnExportPDF.removeAttribute('disabled');

  // Highlight active item in sidebar
  document.querySelectorAll('.file-item').forEach(item => {
    const nameText = item.querySelector('.file-name').textContent;
    if (nameText === activeNoteName) {
      item.classList.add('active');
    } else {
      item.classList.remove('active');
    }
  });

  try {
    const content = await invoke('read_markdown_file', { filePath });
    txtEditor.value = content;
    mdPreview.innerHTML = parseMarkdown(content);
    
    // Default back to preview tab
    document.querySelector('#modeSwitch button[data-mode="preview"]').click();
  } catch (error) {
    mdPreview.innerHTML = `<div class="empty-state"><h3>Error loading note</h3><p>${error}</p></div>`;
  }
}

function toggleEditorMode(mode) {
  currentMode = mode;
  if (mode === 'edit') {
    txtEditor.style.display = 'block';
    mdPreview.style.display = 'none';
    txtEditor.focus();
  } else {
    txtEditor.style.display = 'none';
    mdPreview.style.display = 'block';
    mdPreview.innerHTML = parseMarkdown(txtEditor.value);
  }
}

// ─── PRINT TO PDF EXPORTER ───
function printNoteToPDF() {
  if (!activeNotePath || !activeNoteName) return;

  const renderedHtml = parseMarkdown(txtEditor.value);
  const iframe = document.getElementById('printFrame');
  const doc = iframe.contentDocument || iframe.contentWindow.document;

  doc.open();
  doc.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>${activeNoteName}</title>
        <style>
          body {
            font-family: Georgia, serif;
            font-size: 12pt;
            line-height: 1.6;
            color: #000000;
            padding: 2cm;
            margin: 0;
          }
          h1, h2, h3 {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            margin-top: 20pt;
            margin-bottom: 10pt;
            border-bottom: 1px solid #cccccc;
            padding-bottom: 4pt;
          }
          pre {
            background-color: #f5f5f5;
            border: 1px solid #dddddd;
            padding: 10pt;
            font-family: monospace;
            font-size: 10pt;
            white-space: pre-wrap;
            word-wrap: break-word;
            page-break-inside: avoid;
          }
          code {
            background-color: #f5f5f5;
            font-family: monospace;
            font-size: 10pt;
            padding: 1px 4px;
          }
          .code-keyword { color: #0000ff; font-weight: bold; }
          .code-string { color: #a31515; }
          .code-comment { color: #008000; font-style: italic; }
          .code-type { color: #2b91af; }
          
          blockquote {
            border-left: 3pt solid #666666;
            padding-left: 12pt;
            color: #444444;
            margin-left: 0;
            font-style: italic;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-bottom: 12pt;
          }
          th, td {
            border: 1px solid #cccccc;
            padding: 6pt 10pt;
          }
          th {
            background-color: #eaeaea;
          }
        </style>
      </head>
      <body>
        <div class="print-container">
          <h1 style="border-bottom: 2px solid #000000; padding-bottom: 8pt; margin-top: 0;">${activeNoteName.replace('.md', '')}</h1>
          ${renderedHtml}
        </div>
      </body>
    </html>
  `);
  doc.close();

  // Give resources time to load, then print
  setTimeout(() => {
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
  }, 300);
}

// ─── GRAPH COMPILED DATA MATRIX ───
function rebuildGraph() {
  if (metadataDb.clips.length === 0) {
    graph.setData([], []);
    return;
  }

  // 1. Map clips to Graph Nodes
  const nodes = metadataDb.clips.map(clip => ({
    id: clip.id,
    label: clip.label,
    excerpt: clip.excerpt,
    category: clip.category,
    filePath: clip.filePath
  }));

  // 2. Compute Links by comparing embeddings similarity (threshold > 0.65)
  const links = [];
  const clips = metadataDb.clips;

  for (let i = 0; i < clips.length; i++) {
    const clipA = clips[i];
    for (let j = i + 1; j < clips.length; j++) {
      const clipB = clips[j];
      
      const similarity = dotProduct(clipA.vector, clipB.vector);
      
      if (similarity > 0.65) {
        links.push({
          source: clipA.id,
          target: clipB.id,
          distance: 140 - (similarity * 100) // Closer distance for higher similarity
        });
      }
    }
  }

  graph.setData(nodes, links);
}

function dotProduct(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return dot;
}

// ─── SETTINGS LOGIC ───
function updateSettingsUI() {
  txtSettingFolder.value = settings.target_folder;
  lblFolderName.textContent = settings.target_folder ? getFolderBasename(settings.target_folder) : 'Choose folder...';
  selectAIEngine.value = settings.summary_engine;
  txtOllamaModel.value = settings.ollama_model;
  txtApiKey.value = settings.api_key;

  toggleEngineSubgroups(settings.summary_engine);
}

function toggleEngineSubgroups(engine) {
  groupOllamaConfig.style.display = engine === 'ollama' ? 'block' : 'none';
  groupApiConfig.style.display = engine === 'api' ? 'block' : 'none';
  groupWasmStatus.style.display = engine === 'local-wasm' ? 'block' : 'none';

  if (engine === 'local-wasm' && !isWorkerReady) {
    // Force worker download triggers
    aiWorker.postMessage({ type: 'init' });
  }
}

async function saveConfig() {
  settings.summary_engine = selectAIEngine.value;
  settings.ollama_model = txtOllamaModel.value;
  settings.api_key = txtApiKey.value;

  await invoke('save_settings', { settings });
  settingsModal.classList.remove('active');
}

function updateMonitorToggleUI(isPaused) {
  if (isPaused) {
    btnToggleMonitor.classList.remove('active');
    statusDot.className = 'status-dot paused';
    lblStatus.textContent = 'Monitoring paused';
  } else {
    btnToggleMonitor.classList.add('active');
    statusDot.className = 'status-dot active';
    lblStatus.textContent = 'Monitoring active';
  }
}

// Initialize on window load
window.addEventListener('DOMContentLoaded', init);
