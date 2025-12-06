import os
import sqlite3
import json
from datetime import datetime
from io import StringIO, BytesIO
import csv

from flask import (
    Flask, g, request, jsonify, render_template, session, send_file
)
from flask_cors import CORS
from werkzeug.security import check_password_hash, generate_password_hash

# ------------- Config & Paths -------------
APP_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(APP_DIR, 'expenses.db')
CONFIG_PATH = os.path.join(APP_DIR, 'config.json')
SECRET_KEY = os.environ.get('SPEND_SECRET') or 'change-me-secret-for-local-dev'

# ------------- Ensure config exists (if not, create with default hash) -------------
DEFAULT_PLAIN = 'password123'  # change this immediately
DEFAULT_HASH = generate_password_hash(DEFAULT_PLAIN)

if not os.path.exists(CONFIG_PATH):
    cfg = {"password_hash": DEFAULT_HASH, "notes": "Change password_hash to a new hash for production."}
    with open(CONFIG_PATH, 'w') as fh:
        json.dump(cfg, fh, indent=2)

with open(CONFIG_PATH, 'r') as fh:
    CONFIG = json.load(fh)

# ------------- Flask app -------------
app = Flask(__name__, static_folder='static', template_folder='templates')
app.config.update(SECRET_KEY=SECRET_KEY, SESSION_COOKIE_HTTPONLY=True)
CORS(app, supports_credentials=True)

# ------------- Database helpers -------------
def get_db():
    db = getattr(g, '_database', None)
    if db is None:
        need_create = not os.path.exists(DB_PATH)
        db = g._database = sqlite3.connect(DB_PATH, detect_types=sqlite3.PARSE_DECLTYPES)
        db.row_factory = sqlite3.Row
        if need_create:
            create_tables(db)
    return db

def create_tables(db):
    cur = db.cursor()
    cur.execute('''
        CREATE TABLE expenses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            amount REAL NOT NULL,
            category TEXT NOT NULL,
            note TEXT,
            date TEXT NOT NULL, -- YYYY-MM-DD
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    cur.execute('''
        CREATE TABLE budgets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            month TEXT NOT NULL UNIQUE, -- YYYY-MM
            amount REAL NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    db.commit()

@app.teardown_appcontext
def close_connection(exception):
    db = getattr(g, '_database', None)
    if db is not None:
        db.close()

# ------------- Auth routes & helpers -------------
def is_unlocked():
    return session.get('unlocked') is True

@app.route('/api/login', methods=['POST'])
def api_login():
    data = request.get_json() or {}
    password = data.get('password', '')
    if not password:
        return jsonify({'error': 'password required'}), 400

    pw_hash = CONFIG.get('password_hash')
    if not pw_hash:
        return jsonify({'error': 'no_password_configured'}), 500

    if check_password_hash(pw_hash, password):
        session['unlocked'] = True
        return jsonify({'status': 'ok'})
    else:
        return jsonify({'error': 'invalid_password'}), 401

@app.route('/api/logout', methods=['POST'])
def api_logout():
    session.pop('unlocked', None)
    return jsonify({'status': 'ok'})

@app.route('/api/whoami', methods=['GET'])
def api_whoami():
    return jsonify({'unlocked': True})

# ------------- Expense routes (not - protected) -------------
def require_unlock():
    return None   # ALWAYS ALLOW

@app.route('/api/expenses', methods=['GET', 'POST'])
def api_expenses():
    r = require_unlock()
    if r:
        return r

    db = get_db()
    cur = db.cursor()
    if request.method == 'POST':
        data = request.get_json()
        items = data if isinstance(data, list) else [data]
        inserted = 0
        for it in items:
            try:
                amount = float(it.get('amount', 0))
            except:
                continue
            category = it.get('category') or 'Other'
            note = it.get('note') or ''
            date = it.get('date') or datetime.utcnow().strftime('%Y-%m-%d')
            cur.execute('INSERT INTO expenses (amount, category, note, date) VALUES (?, ?, ?, ?)',
                        (amount, category, note, date))
            inserted += 1
        db.commit()
        return jsonify({'status': 'ok', 'inserted': inserted})

    # GET
    limit = int(request.args.get('limit', 100))
    start_date = request.args.get('start_date')
    end_date = request.args.get('end_date')
    params = []
    q = "SELECT id, amount, category, note, date, created_at FROM expenses"
    if start_date and end_date:
        q += " WHERE date BETWEEN ? AND ?"
        params.extend([start_date, end_date])
    q += " ORDER BY date DESC, created_at DESC LIMIT ?"
    params.append(limit)
    cur.execute(q, params)
    rows = [dict(r) for r in cur.fetchall()]
    return jsonify(rows)
# Delete Expense
@app.route('/api/expenses/<int:expense_id>', methods=['DELETE'])
def api_delete_expense(expense_id):
    db = get_db()
    cur = db.cursor()
    cur.execute("DELETE FROM expenses WHERE id = ?", (expense_id,))
    db.commit()
    return jsonify({"status": "deleted"})
# Update Expense
@app.route('/api/expenses/<int:expense_id>', methods=['PUT'])
def api_update_expense(expense_id):
    data = request.get_json() or {}
    amount = float(data.get("amount"))
    category = data.get("category")
    note = data.get("note")
    date = data.get("date")

    db = get_db()
    cur = db.cursor()
    cur.execute("""
        UPDATE expenses
        SET amount = ?, category = ?, note = ?, date = ?
        WHERE id = ?
    """, (amount, category, note, date, expense_id))
    
    db.commit()
    return jsonify({"status": "updated"})
# -------------------------------------------------
# AVAILABLE DATES (YEAR-MONTH LIST)
# -------------------------------------------------
@app.route('/api/available_dates', methods=['GET'])
def api_available_dates():
    db = get_db()
    cur = db.cursor()

    cur.execute("""
        SELECT DISTINCT SUBSTR(date, 1, 7) AS year_month
        FROM expenses
        ORDER BY year_month DESC
    """)
    rows = [r["year_month"] for r in cur.fetchall()]

    result = {}
    for ym in rows:
        year, month = ym.split("-")
        result.setdefault(year, []).append(month)

    return jsonify(result)


# ------------- Summary & chart -------------
@app.route('/api/summary', methods=['GET'])
def api_summary():
    r = require_unlock()
    if r:
        return r

    month = request.args.get('month')
    if not month:
        month = datetime.utcnow().strftime('%Y-%m')
    start = month + '-01'
    dt = datetime.strptime(start, '%Y-%m-%d')
    if dt.month == 12:
        next_month = dt.replace(year=dt.year+1, month=1, day=1)
    else:
        next_month = dt.replace(month=dt.month+1, day=1)
    end = next_month.strftime('%Y-%m-%d')

    db = get_db()
    cur = db.cursor()
    cur.execute('''
        SELECT category, SUM(amount) as total
        FROM expenses
        WHERE date >= ? AND date < ?
        GROUP BY category
        ORDER BY total DESC
    ''', (start, end))
    by_category = [dict(r) for r in cur.fetchall()]

    cur.execute('SELECT SUM(amount) as total_all FROM expenses WHERE date >= ? AND date < ?', (start, end))
    total_all = cur.fetchone()['total_all'] or 0

    # budget check
    cur.execute('SELECT amount FROM budgets WHERE month = ?', (month,))
    row = cur.fetchone()
    budget_amount = row['amount'] if row else None
    over = None
    if budget_amount is not None:
        over = (total_all > budget_amount)

    return jsonify({'month': month, 'total': total_all, 'by_category': by_category, 'budget': budget_amount, 'over_budget': over})

# ------------- Budget endpoints -------------
@app.route('/api/budget', methods=['GET', 'POST'])
def api_budget():
    r = require_unlock()
    if r:
        return r

    db = get_db()
    cur = db.cursor()
    if request.method == 'POST':
        data = request.get_json() or {}
        month = data.get('month')
        amount = float(data.get('amount', 0))
        if not month or amount <= 0:
            return jsonify({'error': 'bad_request'}), 400
        try:
            cur.execute('INSERT INTO budgets (month, amount) VALUES (?, ?)', (month, amount))
        except sqlite3.IntegrityError:
            cur.execute('UPDATE budgets SET amount = ? WHERE month = ?', (amount, month))
        db.commit()
        return jsonify({'status': 'ok', 'month': month, 'amount': amount})
    else:
        month = request.args.get('month') or datetime.utcnow().strftime('%Y-%m')
        cur.execute('SELECT amount FROM budgets WHERE month = ?', (month,))
        row = cur.fetchone()
        return jsonify({'month': month, 'amount': row['amount'] if row else None})

# ------------- CSV export -------------
@app.route('/api/export_csv', methods=['GET'])
def api_export_csv():
    r = require_unlock()
    if r:
        return r

    start = request.args.get('start')  # YYYY-MM-DD optional
    end = request.args.get('end')
    db = get_db()
    cur = db.cursor()
    params = []
    q = 'SELECT date, category, amount, note FROM expenses'
    if start and end:
        q += ' WHERE date BETWEEN ? AND ?'
        params.extend([start, end])
    q += ' ORDER BY date DESC'
    cur.execute(q, params)
    rows = cur.fetchall()

    si = StringIO()
    writer = csv.writer(si)
    writer.writerow(['date', 'category', 'amount', 'note'])
    for r in rows:
        writer.writerow([r['date'], r['category'], str(r['amount']), r['note'] or ''])
    mem = BytesIO()
    mem.write(si.getvalue().encode('utf-8'))
    mem.seek(0)
    fname = f'expenses_{datetime.utcnow().strftime("%Y%m%d%H%M%S")}.csv'
    return send_file(mem, as_attachment=True, download_name=fname, mimetype='text/csv')

# ------------- Pages -------------
@app.route('/')
def index():
    return render_template('index.html')

@app.route('/login')
def login_page():
    return render_template('login.html')

# ------------- Run -------------
if __name__ == "__main__":
    with app.app_context():
        get_db()

    import os
    port = int(os.environ.get("PORT", 5000))  # Render gives a PORT

    app.run(host="0.0.0.0", port=port)

