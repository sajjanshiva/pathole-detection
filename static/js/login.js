import { $, initTheme, setLoading } from './core/ui.js';
import { api } from './core/api.js';

initTheme();

$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.currentTarget;
  const err = $('#loginError');
  const btn = $('#loginBtn');
  const username = form.username.value.trim();
  const password = form.password.value;
  err.hidden = true;
  if (!username || !password) {
    err.textContent = 'Enter your username and password.';
    err.hidden = false;
    return;
  }
  setLoading(btn, true);
  try {
    await api.login(username, password);
    location.href = '/admin';
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
    form.password.select();
    setLoading(btn, false);
  }
});
