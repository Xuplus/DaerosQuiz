import { createContext, useContext } from 'react';

export type Lang = 'en' | 'es';

type Dict = Record<string, string>;

const en: Dict = {
  app_title: "🧠 Daero's Quiz",
  home: 'Home',
  dismiss: '(tap to dismiss)',
  loading: 'Loading…',

  // nav
  nav_login: 'Log in',
  nav_logout: 'Log out',
  nav_my_quizzes: 'My quizzes',
  nav_admin: 'Admin',
  nav_account: 'Account',

  // landing
  join_title: 'Join a game',
  game_pin: 'Game PIN',
  game_pin_ph: '123456',
  your_name: 'Your name',
  your_name_ph: 'e.g. Antonio',
  join: 'Join',
  coming_soon: 'Live games are coming soon.',
  host_title: 'Hosting a quiz?',
  host_blurb: 'Hosts create quizzes and run games from their account.',
  host_blurb_in: 'Welcome back, {name}.',
  go_my_quizzes: 'Go to my quizzes',
  signup_cta: 'Sign up as a host',

  // auth forms
  email: 'Email',
  email_ph: 'you@example.com',
  password: 'Password',
  password_hint: 'At least {n} characters.',
  display_name: 'Display name',
  display_name_ph: 'Shown to players',
  login_title: 'Host log in',
  login_submit: 'Log in',
  no_account: 'No account yet?',
  signup_title: 'Sign up as a host',
  signup_submit: 'Create account',
  have_account: 'Already have an account?',
  signup_done_title: 'Thanks for signing up!',
  signup_done: 'An admin needs to approve your account before you can log in. Ask them to check the admin page.',
  back_to_login: 'Back to log in',

  // account
  account_title: 'Account',
  change_pw_title: 'Change password',
  must_change_pw: 'An admin reset your password. Choose a new one to continue.',
  current_password: 'Current password',
  new_password: 'New password',
  repeat_password: 'Repeat new password',
  pw_mismatch: 'The new passwords do not match.',
  save: 'Save',
  pw_changed: 'Password changed. Other devices have been logged out.',
  role_admin: 'Admin',
  role_host: 'Host',

  // host home
  my_quizzes_title: 'My quizzes',
  my_quizzes_soon: 'The quiz editor arrives in the next phase. Your account is ready.',

  // admin
  admin_title: 'Users',
  tab_pending: 'Pending',
  tab_active: 'Active',
  tab_disabled: 'Disabled',
  tab_all: 'All',
  no_users: 'No users here.',
  you: 'you',
  status_pending: 'pending',
  status_active: 'active',
  status_disabled: 'disabled',
  joined: 'Joined {date}',
  last_login: 'last login {date}',
  never_logged_in: 'never logged in',
  act_approve: 'Approve',
  act_disable: 'Disable',
  act_enable: 'Enable',
  act_make_admin: 'Make admin',
  act_make_host: 'Make host',
  act_reset_pw: 'Reset password',
  confirm_disable: 'Disable {name}? They will be logged out everywhere.',
  confirm_make_admin: 'Make {name} an admin? Admins can see and change everything.',
  confirm_reset_pw: 'Reset the password for {name}? They will be logged out and must choose a new one.',
  temp_pw_title: 'Temporary password for {name}',
  temp_pw_body: 'Share it with them privately. It is shown only once; they must change it when they log in.',
  copy: 'Copy',
  copied: 'Copied!',
  close: 'Close',

  // field validation
  field_email: 'Enter a valid email address.',
  field_password: 'Password must be {n}–200 characters.',
  field_next: 'New password must be {n}–200 characters.',
  field_displayName: 'Enter a display name (up to 40 characters).',

  // API errors (err_<code>)
  err_bad_request: 'Please check the form.',
  err_unauthorized: 'Please log in.',
  err_forbidden: "You don't have access to that.",
  err_not_found: 'Not found.',
  err_rate_limited: 'Too many attempts. Wait a few minutes and try again.',
  err_csrf: 'Request blocked. Reload the page and try again.',
  err_email_taken: 'An account with that email already exists.',
  err_bad_credentials: 'Wrong email or password.',
  err_account_pending: 'Your account is waiting for admin approval.',
  err_account_disabled: 'This account has been disabled.',
  err_must_change_password: 'Choose a new password first.',
  err_wrong_password: 'Your current password is wrong.',
  err_self_action: "You can't do that to your own account.",
  err_server_error: 'Something went wrong. Try again.',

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
  loading: 'Cargando…',

  nav_login: 'Entrar',
  nav_logout: 'Salir',
  nav_my_quizzes: 'Mis quizzes',
  nav_admin: 'Admin',
  nav_account: 'Cuenta',

  join_title: 'Únete a una partida',
  game_pin: 'PIN de la partida',
  game_pin_ph: '123456',
  your_name: 'Tu nombre',
  your_name_ph: 'p. ej. Antonio',
  join: 'Entrar',
  coming_soon: 'Las partidas en directo llegarán pronto.',
  host_title: '¿Vas a presentar un quiz?',
  host_blurb: 'Los presentadores crean quizzes y dirigen partidas desde su cuenta.',
  host_blurb_in: 'Hola de nuevo, {name}.',
  go_my_quizzes: 'Ir a mis quizzes',
  signup_cta: 'Regístrate como presentador',

  email: 'Correo',
  email_ph: 'tu@ejemplo.com',
  password: 'Contraseña',
  password_hint: 'Al menos {n} caracteres.',
  display_name: 'Nombre visible',
  display_name_ph: 'Lo verán los jugadores',
  login_title: 'Acceso de presentadores',
  login_submit: 'Entrar',
  no_account: '¿Aún no tienes cuenta?',
  signup_title: 'Regístrate como presentador',
  signup_submit: 'Crear cuenta',
  have_account: '¿Ya tienes cuenta?',
  signup_done_title: '¡Gracias por registrarte!',
  signup_done: 'Un administrador tiene que aprobar tu cuenta antes de que puedas entrar. Pídele que revise la página de admin.',
  back_to_login: 'Volver a entrar',

  account_title: 'Cuenta',
  change_pw_title: 'Cambiar contraseña',
  must_change_pw: 'Un administrador ha restablecido tu contraseña. Elige una nueva para continuar.',
  current_password: 'Contraseña actual',
  new_password: 'Nueva contraseña',
  repeat_password: 'Repite la nueva contraseña',
  pw_mismatch: 'Las contraseñas nuevas no coinciden.',
  save: 'Guardar',
  pw_changed: 'Contraseña cambiada. Se ha cerrado la sesión en otros dispositivos.',
  role_admin: 'Admin',
  role_host: 'Presentador',

  my_quizzes_title: 'Mis quizzes',
  my_quizzes_soon: 'El editor de quizzes llega en la siguiente fase. Tu cuenta ya está lista.',

  admin_title: 'Usuarios',
  tab_pending: 'Pendientes',
  tab_active: 'Activos',
  tab_disabled: 'Desactivados',
  tab_all: 'Todos',
  no_users: 'No hay usuarios aquí.',
  you: 'tú',
  status_pending: 'pendiente',
  status_active: 'activo',
  status_disabled: 'desactivado',
  joined: 'Alta {date}',
  last_login: 'último acceso {date}',
  never_logged_in: 'nunca ha entrado',
  act_approve: 'Aprobar',
  act_disable: 'Desactivar',
  act_enable: 'Activar',
  act_make_admin: 'Hacer admin',
  act_make_host: 'Hacer presentador',
  act_reset_pw: 'Restablecer contraseña',
  confirm_disable: '¿Desactivar a {name}? Se cerrará su sesión en todas partes.',
  confirm_make_admin: '¿Hacer admin a {name}? Los admins pueden ver y cambiar todo.',
  confirm_reset_pw: '¿Restablecer la contraseña de {name}? Se cerrará su sesión y tendrá que elegir una nueva.',
  temp_pw_title: 'Contraseña temporal para {name}',
  temp_pw_body: 'Compártela en privado. Solo se muestra una vez; tendrá que cambiarla al entrar.',
  copy: 'Copiar',
  copied: '¡Copiada!',
  close: 'Cerrar',

  field_email: 'Introduce un correo válido.',
  field_password: 'La contraseña debe tener entre {n} y 200 caracteres.',
  field_next: 'La nueva contraseña debe tener entre {n} y 200 caracteres.',
  field_displayName: 'Introduce un nombre visible (hasta 40 caracteres).',

  err_bad_request: 'Revisa el formulario.',
  err_unauthorized: 'Inicia sesión.',
  err_forbidden: 'No tienes acceso a eso.',
  err_not_found: 'No encontrado.',
  err_rate_limited: 'Demasiados intentos. Espera unos minutos y vuelve a probar.',
  err_csrf: 'Petición bloqueada. Recarga la página y vuelve a probar.',
  err_email_taken: 'Ya existe una cuenta con ese correo.',
  err_bad_credentials: 'Correo o contraseña incorrectos.',
  err_account_pending: 'Tu cuenta está pendiente de aprobación.',
  err_account_disabled: 'Esta cuenta está desactivada.',
  err_must_change_password: 'Primero elige una contraseña nueva.',
  err_wrong_password: 'Tu contraseña actual no es correcta.',
  err_self_action: 'No puedes hacer eso con tu propia cuenta.',
  err_server_error: 'Algo ha fallado. Vuelve a intentarlo.',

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
