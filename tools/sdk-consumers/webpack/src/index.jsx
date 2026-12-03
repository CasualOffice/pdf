import { createRoot } from 'react-dom/client';
import Demo from './Demo.jsx';

const el = document.createElement('div');
document.body.style.margin = '0';
document.body.appendChild(el);
createRoot(el).render(<Demo />);
