import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { connectToLanePC } from './utils/files';
import './styles.css';
import './pitch-mapping.css';

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<p style={{ padding: 24 }}>Connecting to the lane PC…</p>);

connectToLanePC().then(() =>
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  ),
);
