import React, { useEffect } from 'react';
import { Homepage } from './components/Homepage';
import { EditorLayout } from './components/EditorLayout';
import { useEditorStore } from './store/useEditorStore';
import { fetchServerConfig } from './services/api';

export const App: React.FC = () => {
  const document = useEditorStore((s) => s.document);
  const setServerConfig = useEditorStore((s) => s.setServerConfig);

  useEffect(() => {
    fetchServerConfig()
      .then((cfg) => setServerConfig(cfg))
      .catch(() => {
        // Server config will use client defaults if offline
      });
  }, [setServerConfig]);

  return document ? <EditorLayout /> : <Homepage />;
};

export default App;

