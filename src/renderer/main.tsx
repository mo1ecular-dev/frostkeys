import { createRoot } from 'react-dom/client';
import { App } from './App';
import { connect } from './lib/state';
import './styles/theme.css';
import './christmas/tokens.css';
import './styles/base.css';
import './styles/glass.css';
import './styles/views.css';

if (import.meta.env.MODE === 'preview') {
  const { createPreview } = await import('./preview');
  window.frostkey = createPreview();
}
await connect();
createRoot(document.getElementById('root')!).render(<App />);
