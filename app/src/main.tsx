import React from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/space-grotesk';
import App from './App';
import './theme/tokens.css';
import './styles.css';
// A file dropped outside a drop zone must never open in place of the app. The drop zones still get their
// own events: preventDefault here only stops the browser's default "open the file" action.
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());
createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
