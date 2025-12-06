// ----------------------------------------------------
// IndexedDB: Store pending expenses when offline
// ----------------------------------------------------
const DB_NAME = 'spend-tracker-db';
const STORE_NAME = 'pending-expenses';
let dbPromise = null;

function openIDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function saveExpenseLocally(exp) {
  const db = await openIDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).add(exp);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

async function getAllLocalExpenses() {
  const db = await openIDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => res(req.result || []);
    req.onerror = () => rej(req.error);
  });
}

async function clearLocalExpenses() {
  const db = await openIDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

// ----------------------------------------------------
// Network helpers
// ----------------------------------------------------
async function apiGet(path) {
  const res = await fetch(path, { credentials: 'same-origin' });
  return res.json();
}

async function apiPost(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body)
  });
  return res;
}

// ----------------------------------------------------
// UI elements (MUST COME BEFORE ANY EVENT LISTENERS)
// ----------------------------------------------------
const netStatus = document.getElementById('net-status');
const expensesList = document.getElementById('expenses-list');
const summaryInfo = document.getElementById('summary-info');
const chartCanvas = document.getElementById('summaryChart');
let chartInstance = null;

// Year/Month Filter
const yearSelect = document.getElementById("year-select");
const monthSelect = document.getElementById("month-select");
const applyFilterBtn = document.getElementById("apply-filter");

// Budget Banner
const budgetValueEl = document.getElementById('budget-value');
const spentValueEl = document.getElementById('spent-value');
const remainingValueEl = document.getElementById('remaining-value');
const budgetInputTop = document.getElementById('budget-amount-top');
const setBudgetTopBtn = document.getElementById('set-budget-top');

// ----------------------------------------------------
// Load Available Years & Months
// ----------------------------------------------------
async function loadAvailableDates() {
  const data = await apiGet('/api/available_dates');
  yearSelect.innerHTML = "";

  Object.keys(data).sort().reverse().forEach(year => {
    const opt = document.createElement("option");
    opt.value = year;
    opt.textContent = year;
    yearSelect.appendChild(opt);
  });

  loadMonthsForYear(Object.keys(data)[0], data);
}

function loadMonthsForYear(year, data) {
  monthSelect.innerHTML = "";
  (data[year] || []).forEach(mon => {
    const opt = document.createElement("option");
    opt.value = mon;
    opt.textContent = mon;
    monthSelect.appendChild(opt);
  });
}

// When year changes → load months
yearSelect.addEventListener("change", async () => {
  const data = await apiGet('/api/available_dates');
  loadMonthsForYear(yearSelect.value, data);
});

// ----------------------------------------------------
// Apply filter for Year/Month
// ----------------------------------------------------
applyFilterBtn.addEventListener("click", async () => {
  const year = yearSelect.value;
  const month = monthSelect.value;
  const yearMonth = `${year}-${month}`;

  await loadSummaryAndChart(yearMonth);
  await loadBudgetPanel(yearMonth);
  await loadExpensesFiltered(yearMonth);
});

// Filter expenses by selected month
async function loadExpensesFiltered(yearMonth) {
  if (!yearMonth) return await loadExpensesAndLocal();

  const [year, month] = yearMonth.split("-");
  const start = `${year}-${month}-01`;

  const dt = new Date(start);
  dt.setMonth(dt.getMonth() + 1);
  const end = dt.toISOString().slice(0, 10);

  let items = [];
  try {
    items = await apiGet(`/api/expenses?start_date=${start}&end_date=${end}&limit=500`);
  } catch (err) {
    items = [];
  }

  const locals = await getAllLocalExpenses();
  const pendingFiltered = locals.filter(l => l.date?.slice(0, 7) === yearMonth);

  renderExpenses([
    ...pendingFiltered.map(x => ({ ...x, pending: true })),
    ...items
  ]);
}

// ----------------------------------------------------
// Budget Panel Loader
// ----------------------------------------------------
async function loadBudgetPanel(yearMonth) {
  const query = yearMonth ? `?month=${yearMonth}` : "";
  try {
    const data = await apiGet('/api/summary' + query);

    const budget = data.budget || 0;
    const spent = parseFloat(data.total || 0);
    const remaining = budget - spent;

    budgetValueEl.textContent = `₹${budget.toLocaleString('en-IN')}`;
    spentValueEl.textContent = `₹${spent.toLocaleString('en-IN')}`;

    remainingValueEl.innerHTML =
      remaining < 0
        ? `<span class="over">-₹${Math.abs(remaining).toLocaleString('en-IN')} (Overspent)</span>`
        : `<span class="ok">₹${remaining.toLocaleString('en-IN')}</span>`;

    if (budget && budgetInputTop) {
      budgetInputTop.value = budget;
    }
  } catch (err) {
    console.log("Budget load failed:", err);
  }
}

// ----------------------------------------------------
// Online/offline indicator
// ----------------------------------------------------
function setStatus() {
  netStatus.textContent = navigator.onLine ? 'online' : 'offline';
}
window.addEventListener('online', async () => {
  setStatus();
  await syncLocal();
  await refreshAll();
});
window.addEventListener('offline', setStatus);
setStatus();

// ----------------------------------------------------
// Expense form
// ----------------------------------------------------
document.getElementById('expense-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const amount = parseFloat(document.getElementById('amount').value);
  const date = document.getElementById('date').value;
  const category = document.getElementById('category').value;
  const note = document.getElementById('note').value;

  const payload = { amount, date, category, note };

  if (navigator.onLine) {
    await apiPost('/api/expenses', payload);
    await refreshAll();
  } else {
    await saveExpenseLocally(payload);
    alert('Saved locally. Will sync when online.');
    await refreshAll();
  }

  e.target.reset();
});

// ----------------------------------------------------
// Sync offline expenses
// ----------------------------------------------------
async function syncLocal() {
  const pend = await getAllLocalExpenses();
  if (!pend.length) return;

  try {
    const res = await apiPost('/api/expenses', pend);
    if (res.ok) {
      await clearLocalExpenses();
    }
  } catch (err) {
    console.error("Sync failed:", err);
  }
}

// ----------------------------------------------------
// Refresh dashboard
// ----------------------------------------------------
async function refreshAll() {
  await loadExpensesAndLocal();
  await loadSummaryAndChart();
}

// ----------------------------------------------------
// Load all expenses (default mode)
// ----------------------------------------------------
async function loadExpensesAndLocal() {
  let items = [];
  try {
    items = await apiGet('/api/expenses?limit=50');
  } catch (err) {
    items = [];
  }

  const locals = await getAllLocalExpenses();
  renderExpenses([
    ...locals.map(x => ({ ...x, pending: true })),
    ...items
  ]);
}

function renderExpenses(items) {
  expensesList.innerHTML = '';
  items.forEach(it => {
    const li = document.createElement('li');
    li.innerHTML = `
      <div>
        <strong>₹${parseFloat(it.amount).toFixed(2)}</strong>
        <small>${it.category}</small><br>
        <small>${it.date}${it.note ? ' — ' + it.note : ''}</small>
      </div>

      <div>
        ${it.pending ? '<em>pending</em>' : `
          <button class="edit-btn" data-id="${it.id}">Edit</button>
          <button class="delete-btn" data-id="${it.id}">Delete</button>
        `}
      </div>
    `;
    expensesList.appendChild(li);
  });
}

// Delete
document.addEventListener("click", async (e) => {
  if (e.target.classList.contains("delete-btn")) {
    const id = e.target.getAttribute("data-id");
    if (confirm("Delete this expense?")) {
      await fetch(`/api/expenses/${id}`, { method: "DELETE" });
      await refreshAll();
    }
  }
});

// Edit
document.addEventListener("click", async (e) => {
  if (e.target.classList.contains("edit-btn")) {
    const id = e.target.getAttribute("data-id");
    const parent = e.target.closest("li");

    const amountText = parent.querySelector("strong").innerText.replace("₹", "");
    const categoryText = parent.querySelector("small").innerText;
    const detailsLine = parent.querySelectorAll("small")[1].innerText;
    const [dateText, noteTextRaw] = detailsLine.split(" — ");
    const noteText = noteTextRaw || "";

    const amount = prompt("Enter new amount:", amountText);
    const category = prompt("Enter new category:", categoryText);
    const note = prompt("Enter new note:", noteText);
    const date = prompt("Enter new date (YYYY-MM-DD):", dateText);

    if (amount && category && date) {
      await fetch(`/api/expenses/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount, category, note, date })
      });
      await refreshAll();
    }
  }
});

// ----------------------------------------------------
// Summary + Chart Loader
// ----------------------------------------------------
async function loadSummaryAndChart(yearMonth) {
  const month = yearMonth || new Date().toISOString().slice(0, 7);

  try {
    const data = await apiGet('/api/summary?month=' + month);
    renderSummary(data);
    renderChart(data);
  } catch {}
}

function renderSummary(data) {
  summaryInfo.innerHTML = `<strong>${data.month}</strong> — Total: ₹${(data.total || 0).toFixed(2)}<br>`;

  if (data.budget) {
    summaryInfo.innerHTML += `Budget: ₹${data.budget.toFixed(2)} 
      ${data.over_budget ? '<strong style="color:red">OVER BUDGET</strong>' : ''}<br>`;
  }

  const ul = document.createElement('ul');
  (data.by_category || []).forEach(c => {
    const li = document.createElement('li');
    li.textContent = `${c.category}: ₹${c.total.toFixed(2)}`;
    ul.appendChild(li);
  });
  summaryInfo.appendChild(ul);
}

function renderChart(data) {
  const labels = (data.by_category || []).map(c => c.category);
  const values = (data.by_category || []).map(c => c.total);

  if (chartInstance) {
    chartInstance.data.labels = labels;
    chartInstance.data.datasets[0].data = values;
    chartInstance.update();
    return;
  }

  chartInstance = new Chart(chartCanvas.getContext('2d'), {
    type: 'pie',
    data: {
      labels,
      datasets: [{ data: values }]
    },
    options: { responsive: true }
  });
}

// ----------------------------------------------------
// Save Budget
// ----------------------------------------------------
document.getElementById('set-budget').addEventListener('click', async () => {
  const amount = parseFloat(document.getElementById('budget-amount').value);
  if (!amount || amount <= 0) return alert('Enter a valid amount');

  const month = new Date().toISOString().slice(0, 7);
  await apiPost('/api/budget', { month, amount });
  alert("Budget set!");

  await loadSummaryAndChart(month);
});

// Top Banner Budget Button
if (setBudgetTopBtn) {
  setBudgetTopBtn.addEventListener('click', async () => {
    const amount = parseFloat(budgetInputTop.value);
    if (!amount || amount <= 0) return alert('Enter a valid amount');

    const month = new Date().toISOString().slice(0, 7);
    await apiPost('/api/budget', { month, amount });
    alert("Budget saved!");

    await loadBudgetPanel(month);
    await loadSummaryAndChart(month);
    await refreshAll();
  });
}

// ----------------------------------------------------
// Export CSV
// ----------------------------------------------------
document.getElementById('export-csv').addEventListener('click', async () => {
  const month = new Date().toISOString().slice(0, 7);
  const start = `${month}-01`;

  const dt = new Date(start);
  dt.setMonth(dt.getMonth() + 1);
  const end = dt.toISOString().slice(0, 10);

  window.location = `/api/export_csv?start=${start}&end=${end}`;
});

// ----------------------------------------------------
// Init (LOAD EVERYTHING)
// ----------------------------------------------------
(async function init(){
  await loadAvailableDates();
  const month = new Date().toISOString().slice(0,7);
  await loadBudgetPanel(month);
  await refreshAll();
})();
