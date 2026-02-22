import { useEffect, useMemo, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string';
import mermaid from 'mermaid';
import './App.css';

const STARTER_DIAGRAM = `flowchart TD
  A[User edits Mermaid code] --> B{Debounced render}
  B -->|Valid| C[Live SVG preview]
  B -->|Invalid| D[Inline parse error]
  C --> E[Export SVG]
  C --> F[Export PNG]
  C --> G[Export Markdown]
`;

const STORAGE_KEY = 'mermaid-renderer.source.v1';

type MarkdownMode = 'fenced' | 'image-link';

function encodeSourceToHash(source: string): string {
  const encoded = compressToEncodedURIComponent(source);
  return `#code=${encoded}`;
}

function decodeSourceFromHash(hash: string): string | null {
  const rawHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(rawHash);
  const encoded = params.get('code');
  if (!encoded) {
    return null;
  }

  const decoded = decompressFromEncodedURIComponent(encoded);
  return decoded ?? null;
}

function getInitialSource(): string {
  if (typeof window === 'undefined') {
    return STARTER_DIAGRAM;
  }

  const fromHash = decodeSourceFromHash(window.location.hash);
  if (fromHash) {
    return fromHash;
  }

  try {
    const fromStorage = window.localStorage.getItem(STORAGE_KEY);
    if (fromStorage) {
      return fromStorage;
    }
  } catch {
    // localStorage may be blocked by browser settings.
  }

  return STARTER_DIAGRAM;
}

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function svgToPngBlob(svgMarkup: string, scale: number): Promise<Blob> {
  const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const image = new Image();
    image.decoding = 'async';

    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Unable to render SVG for PNG export.'));
      image.src = url;
    });

    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas context is unavailable.');
    }

    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.drawImage(image, 0, 0);

    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    });

    if (!pngBlob) {
      throw new Error('Failed to create PNG blob.');
    }

    return pngBlob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function App() {
  const [source, setSource] = useState<string>(getInitialSource);
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [pngScale, setPngScale] = useState<number>(2);
  const [markdownMode, setMarkdownMode] = useState<MarkdownMode>('fenced');
  const [isExportingPng, setIsExportingPng] = useState<boolean>(false);
  const [shareMessage, setShareMessage] = useState<string>('');
  const renderVersionRef = useRef<number>(0);

  useEffect(() => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'loose',
      theme: 'default',
      suppressErrorRendering: true,
    });
  }, []);

  useEffect(() => {
    const timeoutId = window.setTimeout(async () => {
      const nextVersion = renderVersionRef.current + 1;
      renderVersionRef.current = nextVersion;
      setIsRendering(true);

      try {
        const { svg: nextSvg } = await mermaid.render(`diagram-${nextVersion}`, source);
        if (nextVersion !== renderVersionRef.current) {
          return;
        }
        setSvg(nextSvg);
        setError('');
      } catch (renderErr) {
        if (nextVersion !== renderVersionRef.current) {
          return;
        }

        const message = renderErr instanceof Error ? renderErr.message : String(renderErr);
        setError(message);
      } finally {
        if (nextVersion === renderVersionRef.current) {
          setIsRendering(false);
        }
      }
    }, 120);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [source]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, source);
    } catch {
      // Ignore storage errors.
    }
  }, [source]);

  useEffect(() => {
    const nextHash = encodeSourceToHash(source);
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }, [source]);

  useEffect(() => {
    const onHashChange = (): void => {
      const fromHash = decodeSourceFromHash(window.location.hash);
      if (fromHash && fromHash !== source) {
        setSource(fromHash);
      }
    };

    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [source]);

  useEffect(() => {
    if (!shareMessage) {
      return;
    }

    const timeoutId = window.setTimeout(() => setShareMessage(''), 1800);
    return () => window.clearTimeout(timeoutId);
  }, [shareMessage]);

  const markdownOutput = useMemo(() => {
    if (markdownMode === 'image-link') {
      return '![Diagram](diagram.svg)';
    }

    return `\`\`\`mermaid\n${source}\n\`\`\``;
  }, [markdownMode, source]);

  const handleExportSvg = (): void => {
    if (!svg) {
      return;
    }

    downloadBlob('diagram.svg', new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  };

  const handleExportPng = async (): Promise<void> => {
    if (!svg) {
      return;
    }

    setIsExportingPng(true);
    try {
      const blob = await svgToPngBlob(svg, pngScale);
      downloadBlob('diagram.png', blob);
    } catch (exportErr) {
      const message = exportErr instanceof Error ? exportErr.message : String(exportErr);
      setError(message);
    } finally {
      setIsExportingPng(false);
    }
  };

  const handleExportMarkdown = (): void => {
    downloadBlob('diagram.md', new Blob([markdownOutput], { type: 'text/markdown;charset=utf-8' }));
  };

  const handleCopyShareLink = async (): Promise<void> => {
    const url = new URL(window.location.href);
    url.hash = encodeSourceToHash(source);

    try {
      await navigator.clipboard.writeText(url.toString());
      setShareMessage('Share link copied');
    } catch {
      setShareMessage('Clipboard blocked');
    }
  };

  return (
    <main className="app-shell">
      <header className="toolbar">
        <div className="toolbar-title">
          <h1>Mermaid Renderer</h1>
          <p>Live preview and export pipeline for Mermaid diagrams.</p>
        </div>

        <div className="toolbar-controls">
          <label>
            PNG scale
            <select
              value={String(pngScale)}
              onChange={(event) => setPngScale(Number(event.target.value))}
            >
              <option value="1">1x</option>
              <option value="2">2x</option>
              <option value="3">3x</option>
            </select>
          </label>

          <label>
            Markdown mode
            <select
              value={markdownMode}
              onChange={(event) => setMarkdownMode(event.target.value as MarkdownMode)}
            >
              <option value="fenced">Fenced mermaid</option>
              <option value="image-link">Image link</option>
            </select>
          </label>

          <button onClick={handleExportSvg} disabled={!svg || !!error}>
            Export SVG
          </button>
          <button onClick={() => void handleExportPng()} disabled={!svg || !!error || isExportingPng}>
            {isExportingPng ? 'Exporting...' : 'Export PNG'}
          </button>
          <button onClick={handleExportMarkdown}>Export Markdown</button>
          <button onClick={() => void handleCopyShareLink()}>Copy Share Link</button>
          <button onClick={() => setSource(STARTER_DIAGRAM)}>Reset</button>
        </div>
      </header>

      <section className="workspace">
        <article className="panel editor-panel">
          <h2>Editor</h2>
          <CodeMirror
            value={source}
            height="65vh"
            onChange={(value) => setSource(value)}
            extensions={[markdown()]}
            basicSetup={{
              highlightActiveLine: true,
              highlightSelectionMatches: true,
              lineNumbers: true,
              foldGutter: true,
            }}
            theme="dark"
          />
        </article>

        <article className="panel preview-panel">
          <h2>Preview</h2>
          {shareMessage && <p className="status">{shareMessage}</p>}
          {isRendering && !error && <p className="status">Rendering...</p>}
          {error && <pre className="error-block">{error}</pre>}
          {!error && <div className="preview-canvas" dangerouslySetInnerHTML={{ __html: svg }} />}
        </article>
      </section>
    </main>
  );
}

export default App;
