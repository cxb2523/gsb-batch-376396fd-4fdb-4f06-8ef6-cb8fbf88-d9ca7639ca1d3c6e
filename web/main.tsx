import React from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App';
import {connect, set} from './store';
import '../shared/fontfaces';
import './styles.css';
import './pro.css';

connect();
if (new URLSearchParams(location.search).get('follow') === '1') set({follow: true});
createRoot(document.getElementById('root')!).render(<App />);
