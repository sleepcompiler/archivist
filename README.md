# Archivist

Archivist is a **local-first, semantic markdown clipboard manager** built as a cross-platform desktop application using **Tauri v2**, **Rust**, and **Vanilla Javascript**. 

It continuously monitors your system clipboard, automatically categorizes incoming snippets using local AI embeddings, appends them to structured Markdown notes, and builds an interactive force-directed connection graph showing how your clipboard entries relate to one another.

---

## System Architecture

```mermaid
flowchart TD
    subgraph "Rust Backend (System OS)"
        Clipboard[System Clipboard] -- "arboard (polling 500ms)" --> MonitorThread["Clipboard Monitor Thread"]
        MonitorThread -- "Event: new-clip" --> Frontend
        
        Disk[("Markdown Workspace")] <--> IPC["Tauri IPC Command Handlers"]
    end

    subgraph "Frontend Client (Vite + Webview)"
        Frontend["main.js"] <--> WebWorker["Web Worker (worker.js)"]
        WebWorker -- "Embeddings Pipeline" --> HF["Transformers.js / WebGPU"]
        
        Frontend <--> IPC
        Frontend --> Graph["Semantic Graph (graph.js)"]
        Frontend --> HTML["UI View (index.html)"]
    end
```

---

## Core Features

*   **Background Clipboard Monitoring:** A lightweight Rust background thread polls the system clipboard at 500ms intervals, avoiding UI thread performance hits.
*   **Semantic Categorization (Local AI):** Uses `@xenova/transformers` (`all-MiniLM-L6-v2`) in a dedicated Web Worker to extract text embeddings client-side. Clips are categorized into:
    *   `Coding.md` (automatic syntax formatting detect)
    *   `Research.md` (articles, references, URLs)
    *   `Inbox.md` (reminders, quick lists, unsorted thoughts)
*   **Interactive Semantic Graph:** A custom 2D Canvas force-directed physics engine. Nodes represent clips; links are generated dynamically based on embedding vector similarity (threshold `> 0.65`).
*   **Markdown Workspace editor:** View, parse, and edit notes natively with simple regex-based syntax highlighting.
*   **Print-to-PDF Exporting:** Export any workspace note into a clean, system-rendered PDF document.
*   **AI Auto-Titling Configurations:** Choose how clipping headings are generated:
    *   *Local WebGPU/Wasm* (Fully client-side embedding)
    *   *Local Ollama* (Integrates with local models like `llama3.2`)
    *   *Cloud APIs* (Groq/OpenAI completions with custom prompts)
    *   *Regex Heuristics* (Zero-overhead local fallback parsing)

---

## Project Structure

```
archivist/
├── index.html            # Main webview interface and settings layout
├── package.json          # Frontend dependencies & npm script definitions
├── vite.config.js        # Vite compilation configurations
├── src/                  # Frontend source code
│   ├── main.js           # Coordinates IPC, Web Worker messages, and UI DOM states
│   ├── style.css         # Modern, fluent design UI stylesheets with dark mode variables
│   ├── graph.js          # Custom 2D Canvas force-directed graph rendering and physics
│   ├── utils.js          # Regex-based markdown parser, date formatter, and code highlighting
│   └── worker.js         # Dedicated Web Worker hosting the local feature extraction model
└── src-tauri/            # Tauri desktop configuration and Rust source code
    ├── Cargo.toml        # Backend crates list (arboard, rfd, serde, tauri)
    ├── tauri.conf.json   # Desktop app package descriptors, capabilities, and configurations
    └── src/
        ├── main.rs       # Platform entrypoint
        └── lib.rs        # Core Tauri setup, system clipboard thread, and file IO IPC commands
```

---

## Getting Started

### Prerequisites

To build and run Archivist, ensure you have the following installed:
1.  **Node.js** (v18 or higher recommended)
2.  **Rust / Cargo** (via [rustup](https://rustup.rs/))
3.  Tauri development dependencies for your specific OS (see [Tauri's prerequisites guide](https://v2.tauri.app/start/prerequisites/)).

### Installation & Run

1.  Clone the repository and navigate to the project directory:
    ```bash
    cd archivist
    ```

2.  Install dependencies:
    ```bash
    npm install
    ```

3.  Launch the application in development mode:
    ```bash
    npm run tauri dev
    ```

---

## Configuration & Customization

When you open Archivist for the first time:
1.  Select a **Workspace Folder**. All clips are saved here as `.md` files. A hidden file named `.archivist_metadata.json` stores embedding data for graph generation.
2.  Navigate to **Settings** to customize the Summarization Engine:
    *   Select `Local WebGPU/Wasm` to download and cache the embedding model (~350MB).
    *   Select `Local Ollama` if you have Ollama running locally.
    *   Select `External AI API` and supply a token to use cloud completion engines.
