import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import App from './App';
import { setAxisUser } from '@axis/crdt';
import '@fontsource-variable/inter';
import '@axis/ui/theme.css';
import './sw-register';
import './app/theme';
import './app/viewport';
import './app/native';

// 先本地模式占位初始化 store,保证首次渲染 useAxis 非空;
// AuthProvider 拿到会话后再切换到真实账号(本地数据自动迁入)
setAxisUser('local');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
