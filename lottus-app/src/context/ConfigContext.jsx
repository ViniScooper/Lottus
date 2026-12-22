import React, { createContext, useState, useEffect } from 'react';
import { getConfig } from '../services/api';

export const ConfigContext = createContext();

const CONFIG_CACHE_KEY = 'lottus_site_config_v1';

function readCachedConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export const ConfigProvider = ({ children }) => {
  const [config, setConfig] = useState(() => readCachedConfig());
  const [loadingConfig, setLoadingConfig] = useState(() => !readCachedConfig());

  useEffect(() => {
    const fetchConfig = async () => {
      try {
        const data = await getConfig();
        setConfig(data);
        try {
          localStorage.setItem(CONFIG_CACHE_KEY, JSON.stringify(data));
        } catch {}
      } catch (error) {
        console.error('Erro ao buscar configurações:', error);
      } finally {
        setLoadingConfig(false);
      }
    };
    fetchConfig();
  }, []);

  return (
    <ConfigContext.Provider value={{ config, loadingConfig }}>
      {children}
    </ConfigContext.Provider>
  );
};
