// A Server Component page that renders the editor through a client component.
// The editor runs PDFium in WebAssembly + Web Workers, so it renders on the client
// only (`ssr: false`); the SDK's modules are still safe to import on the server.
import Editor from './Editor.jsx';

export default function Page() {
  return <Editor />;
}
