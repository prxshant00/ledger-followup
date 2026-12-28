import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';
import { PilotAccess } from './components/PilotAccess';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PilotAccess><App /></PilotAccess>
  </StrictMode>
);
