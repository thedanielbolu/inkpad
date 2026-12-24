import 'pdfjs-dist/web/pdf_viewer.css';
import './styles/app.css';
import './styles/mercury.css';
import './styles/touch.css';
import { app } from './core/app';
import { installBuiltins } from './core/builtins';
import { features } from './features';
import { Shell } from './ui/shell';
import { initTouch } from './ui/touch';

initTouch();
installBuiltins(app);
for (const f of features) {
  try {
    f.install(app);
  } catch (err) {
    console.error(`[inkpad] feature "${f.id}" failed to install`, err);
  }
}
app.shell = new Shell(app);
app.shell.mount(document.getElementById('root')!);
app.setMode('view');
app.platform.ready();
app.emit('ready');

// Handy for debugging in DevTools.
(window as any).inkpad = app;
