async function postJSON(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    credentials: 'same-origin',
    body: JSON.stringify(payload)
  });
  return res;
}

document.addEventListener('DOMContentLoaded', () => {
  const loginForm = document.getElementById('login-form');
  const signupForm = document.getElementById('signup-form');
  const msg = document.getElementById('msg');

  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('username').value;
      const password = document.getElementById('password').value;
      const res = await postJSON('/api/login', {username, password});
      if (res.ok) {
        window.location = '/';
      } else {
        const data = await res.json();
        msg.textContent = data.error || 'Login failed';
      }
    });
  }
if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        window.location = '/';
    });
}
  if (signupForm) {
    signupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('username').value;
      const password = document.getElementById('password').value;
      const res = await postJSON('/api/signup', {username, password});
      if (res.ok) {
        // go to login
        window.location = '/login';
      } else {
        const data = await res.json();
        msg.textContent = data.error || 'Signup failed';
      }
    });
  }
});
