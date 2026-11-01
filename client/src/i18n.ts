import { createContext, useContext } from 'react';

export type Lang = 'en' | 'es';

type Dict = Record<string, string>;

const en: Dict = {
  app_title: "🧠 Daero's Quiz",
  home: 'Home',
  dismiss: '(tap to dismiss)',

  // landing
  join_title: 'Join a game',
  game_pin: 'Game PIN',
  game_pin_ph: '123456',
  your_name: 'Your name',
  your_name_ph: 'e.g. Antonio',
  join: 'Join',
  coming_soon: 'Live games are coming soon.',
  host_title: 'Hosting a quiz?',
  host_blurb: 'Hosts create quizzes and run games from their account. Sign-up opens soon.',

  // connection
  conn_connecting: 'Connecting…',
  conn_ok: 'Connected',
  conn_offline: 'Offline — retrying…',
  conn_reload: 'A new version is available. Please reload the page.',
  reload: 'Reload',
};

const es: Dict = {
  app_title: "🧠 Daero's Quiz",
  home: 'Inicio',
  dismiss: '(toca para cerrar)',

  join_title: 'Únete a una partida',
  game_pin: 'PIN de la partida',
  game_pin_ph: '123456',
  your_name: 'Tu nombre',
  your_name_ph: 'p. ej. Antonio',
  join: 'Entrar',
  coming_soon: 'Las partidas en directo llegarán pronto.',
  host_title: '¿Vas a presentar un quiz?',
  host_blurb: 'Los presentadores crean quizzes y dirigen partidas desde su cuenta. El registro abrirá pronto.',

  conn_connecting: 'Conectando…',
  conn_ok: 'Conectado',
  conn_offline: 'Sin conexión — reintentando…',
  conn_reload: 'Hay una versión nueva. Recarga la página.',
  reload: 'Recargar',
};

export const dictionaries: Record<Lang, Dict> = { en, es };

const LANG_KEY = 'daerosquiz.lang';

export function detectLang(): Lang {
  const saved = localStorage.getItem(LANG_KEY);
  if (saved === 'en' || saved === 'es') return saved;
  const nav = (navigator.language || (navigator.languages && navigator.languages[0]) || 'en').toLowerCase();
  return nav.startsWith('es') ? 'es' : 'en';
}

export function saveLang(lang: Lang): void {
  localStorage.setItem(LANG_KEY, lang);
}

export type Translate = (key: string, params?: Record<string, string | number>) => string;

export const LangContext = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({
  lang: 'en',
  setLang: () => {},
});

export function useLang() {
  return useContext(LangContext);
}

export function useT(): Translate {
  const { lang } = useContext(LangContext);
  return (key, params) => {
    let s = dictionaries[lang][key] ?? dictionaries.en[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        s = s.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
      }
    }
    return s;
  };
}
