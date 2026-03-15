/* ============================================================
   TODO App — app.js
   全機能をIIFEで封じ込め、グローバル変数を汚染しない
   ============================================================ */
(function() {
  'use strict';

  /* ----------------------------------------------------------
     定数
  ---------------------------------------------------------- */
  const STORAGE_DATA = 'todo_app_data';
  const STORAGE_UI   = 'todo_app_ui';
  const UNDO_TIMEOUT = 5000;

  // カテゴリーカラーパレット
  const CAT_COLORS = [
    '#6366f1','#f97316','#22c55e','#ef4444','#3b82f6',
    '#a855f7','#ec4899','#14b8a6','#eab308','#8b5cf6',
  ];

  /* ----------------------------------------------------------
     状態
  ---------------------------------------------------------- */
  const State = {
    todos: [],
    categories: [],          // { name, color }
    ui: {
      theme: 'light',
      filterStatus: 'all',   // all | active | completed | today | overdue
      filterCategory: null,  // null = すべて
      search: '',
      sort: 'order',         // order | createdAt | dueDate | priority
      completedCollapsed: false,
    },
    deleted: [],             // { todo, index }[] アンドゥスタック
    _undoTimer: null,
    _dragId: null,
  };

  /* ----------------------------------------------------------
     StorageModule
  ---------------------------------------------------------- */
  const Storage = {
    _saveTimer: null,

    load() {
      try {
        const raw = localStorage.getItem(STORAGE_DATA);
        if (raw) {
          const data = JSON.parse(raw);
          State.todos      = data.todos      || [];
          State.categories = data.categories || [];
        }
      } catch(e) { console.warn('データ読み込みエラー', e); }

      try {
        const raw = localStorage.getItem(STORAGE_UI);
        if (raw) {
          const ui = JSON.parse(raw);
          Object.assign(State.ui, ui);
          // ephemeralなものを除外
          delete State.ui.completedCollapsed; // リセット
        }
      } catch(e) {}

      // デフォルトカテゴリー
      if (State.categories.length === 0) {
        State.categories = [
          { name: 'Inbox',    color: CAT_COLORS[0] },
          { name: '仕事',     color: CAT_COLORS[4] },
          { name: '個人',     color: CAT_COLORS[2] },
        ];
      }
    },

    save() {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => {
        try {
          localStorage.setItem(STORAGE_DATA, JSON.stringify({
            todos:      State.todos,
            categories: State.categories,
          }));
          localStorage.setItem(STORAGE_UI, JSON.stringify(State.ui));
        } catch(e) { console.warn('保存エラー', e); }
      }, 80);
    },

    saveImmediate() {
      clearTimeout(this._saveTimer);
      try {
        localStorage.setItem(STORAGE_DATA, JSON.stringify({
          todos:      State.todos,
          categories: State.categories,
        }));
        localStorage.setItem(STORAGE_UI, JSON.stringify(State.ui));
      } catch(e) {}
    },
  };

  /* ----------------------------------------------------------
     ユーティリティ
  ---------------------------------------------------------- */
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function today() {
    return new Date().toISOString().slice(0, 10);
  }

  function formatDate(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-');
    return `${parseInt(m)}/${parseInt(d)}`;
  }

  function isToday(iso) { return iso === today(); }

  function isOverdue(iso) {
    if (!iso) return false;
    return iso < today();
  }

  function sanitizeText(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }

  function debounce(fn, ms) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  function getCategoryColor(name) {
    const cat = State.categories.find(c => c.name === name);
    return cat ? cat.color : CAT_COLORS[0];
  }

  /* ----------------------------------------------------------
     TodoModule — CRUD
  ---------------------------------------------------------- */
  const Todo = {
    create(fields) {
      const maxOrder = State.todos.reduce((m, t) => Math.max(m, t.order || 0), 0);
      const todo = {
        id:          uid(),
        title:       (fields.title || '').trim(),
        notes:       (fields.notes || '').trim(),
        priority:    fields.priority    || 'none',
        dueDate:     fields.dueDate     || null,
        category:    (fields.category || 'Inbox').trim() || 'Inbox',
        completed:   false,
        completedAt: null,
        createdAt:   new Date().toISOString(),
        updatedAt:   new Date().toISOString(),
        order:       maxOrder + 1,
      };

      // 新カテゴリーが入力されたら追加
      Category.ensureExists(todo.category);

      State.todos.push(todo);
      Storage.save();
      Render.render();
      return todo;
    },

    update(id, fields) {
      const todo = State.todos.find(t => t.id === id);
      if (!todo) return;
      Object.assign(todo, fields);
      todo.updatedAt = new Date().toISOString();
      if (fields.category) Category.ensureExists(fields.category);
      Storage.save();
      Render.render();
    },

    toggle(id) {
      const todo = State.todos.find(t => t.id === id);
      if (!todo) return;
      todo.completed   = !todo.completed;
      todo.completedAt = todo.completed ? new Date().toISOString() : null;
      todo.updatedAt   = new Date().toISOString();
      Storage.save();
      Render.render();
    },

    remove(id) {
      const idx  = State.todos.findIndex(t => t.id === id);
      if (idx < 0) return;
      const todo = State.todos.splice(idx, 1)[0];
      State.deleted.push({ todo, index: idx });
      Storage.save();
      Render.render();
      Undo.show(todo.title);
    },

    reorder(id, newOrder) {
      const todo = State.todos.find(t => t.id === id);
      if (!todo) return;
      todo.order = newOrder;
      todo.updatedAt = new Date().toISOString();
      // 間隔が狭くなったら正規化
      const sorted = [...State.todos].sort((a, b) => a.order - b.order);
      const min = sorted.reduce((m, t, i) => {
        if (i === 0) return m;
        return Math.min(m, t.order - sorted[i-1].order);
      }, Infinity);
      if (min < 0.001) {
        sorted.forEach((t, i) => { t.order = i + 1; });
      }
      Storage.save();
      Render.render();
    },

    getAll() { return State.todos; },
  };

  /* ----------------------------------------------------------
     CategoryModule
  ---------------------------------------------------------- */
  const Category = {
    ensureExists(name) {
      if (!name || name === 'Inbox') {
        if (!State.categories.find(c => c.name === 'Inbox')) {
          State.categories.unshift({ name: 'Inbox', color: CAT_COLORS[0] });
        }
        return;
      }
      if (!State.categories.find(c => c.name === name)) {
        const color = CAT_COLORS[State.categories.length % CAT_COLORS.length];
        State.categories.push({ name, color });
      }
    },

    add(name) {
      name = name.trim();
      if (!name || State.categories.find(c => c.name === name)) return false;
      const color = CAT_COLORS[State.categories.length % CAT_COLORS.length];
      State.categories.push({ name, color });
      Storage.save();
      Render.renderSidebar();
      return true;
    },

    remove(name) {
      if (name === 'Inbox') return; // Inboxは削除不可
      const idx = State.categories.findIndex(c => c.name === name);
      if (idx < 0) return;
      State.categories.splice(idx, 1);
      // 関連タスクをInboxに移動
      State.todos.forEach(t => {
        if (t.category === name) t.category = 'Inbox';
      });
      if (State.ui.filterCategory === name) State.ui.filterCategory = null;
      Storage.save();
      Render.render();
    },
  };

  /* ----------------------------------------------------------
     FilterModule
  ---------------------------------------------------------- */
  const Filter = {
    PRIORITY_WEIGHT: { high: 3, medium: 2, low: 1, none: 0 },

    getVisible() {
      const { filterStatus, filterCategory, search, sort } = State.ui;
      const q = search.trim().toLowerCase();
      const t = today();

      let list = State.todos.filter(todo => {
        // ステータスフィルター
        if (filterStatus === 'active'    && todo.completed)  return false;
        if (filterStatus === 'completed' && !todo.completed) return false;
        if (filterStatus === 'today') {
          if (todo.completed) return false;
          if (todo.dueDate !== t) return false;
        }
        if (filterStatus === 'overdue') {
          if (todo.completed) return false;
          if (!todo.dueDate || todo.dueDate >= t) return false;
        }

        // カテゴリーフィルター
        if (filterCategory && todo.category !== filterCategory) return false;

        // 検索
        if (q) {
          const haystack = [todo.title, todo.notes, todo.category]
            .join(' ').toLowerCase();
          if (!haystack.includes(q)) return false;
        }

        return true;
      });

      // ソート
      list.sort((a, b) => {
        switch (sort) {
          case 'priority':
            return (this.PRIORITY_WEIGHT[b.priority] || 0)
                 - (this.PRIORITY_WEIGHT[a.priority] || 0);
          case 'dueDate': {
            // nullを後ろに
            if (!a.dueDate && !b.dueDate) return 0;
            if (!a.dueDate) return 1;
            if (!b.dueDate) return -1;
            return a.dueDate.localeCompare(b.dueDate);
          }
          case 'createdAt':
            return b.createdAt.localeCompare(a.createdAt);
          case 'order':
          default:
            return (a.order || 0) - (b.order || 0);
        }
      });

      return list;
    },

    getCounts() {
      const todayStr = today();
      return {
        all:       State.todos.length,
        active:    State.todos.filter(t => !t.completed).length,
        completed: State.todos.filter(t =>  t.completed).length,
        today:     State.todos.filter(t => !t.completed && t.dueDate === todayStr).length,
        overdue:   State.todos.filter(t => !t.completed && t.dueDate && t.dueDate < todayStr).length,
      };
    },
  };

  /* ----------------------------------------------------------
     UndoModule
  ---------------------------------------------------------- */
  const Undo = {
    show(title) {
      clearTimeout(State._undoTimer);
      const msg = document.getElementById('snackbar-msg');
      const bar = document.getElementById('snackbar');
      const short = title.length > 20 ? title.slice(0, 20) + '…' : title;
      msg.textContent = `「${short}」を削除しました`;
      bar.hidden = false;
      State._undoTimer = setTimeout(() => this.dismiss(), UNDO_TIMEOUT);
    },

    undo() {
      const item = State.deleted.pop();
      if (!item) return;
      State.todos.splice(item.index, 0, item.todo);
      Storage.save();
      Render.render();
      this.dismiss();
    },

    dismiss() {
      clearTimeout(State._undoTimer);
      document.getElementById('snackbar').hidden = true;
    },
  };

  /* ----------------------------------------------------------
     ThemeModule
  ---------------------------------------------------------- */
  const Theme = {
    apply(theme) {
      document.documentElement.setAttribute('data-theme', theme);
      State.ui.theme = theme;
      const label = document.getElementById('theme-label');
      if (label) label.textContent = theme === 'dark' ? 'ダークモード' : 'ライトモード';
      Storage.save();
    },

    toggle() {
      this.apply(State.ui.theme === 'dark' ? 'light' : 'dark');
    },
  };

  /* ----------------------------------------------------------
     ModalModule
  ---------------------------------------------------------- */
  const Modal = {
    _mode: 'create',
    _editId: null,
    _prevFocus: null,

    open(mode, id) {
      this._mode   = mode;
      this._editId = id || null;
      this._prevFocus = document.activeElement;

      const modal = document.getElementById('todo-modal');
      const title = document.getElementById('modal-title');
      const form  = document.getElementById('todo-form');
      form.reset();
      document.getElementById('title-error').textContent = '';

      // カテゴリーdatalist更新
      const dl = document.getElementById('category-datalist');
      dl.innerHTML = State.categories
        .map(c => `<option value="${sanitizeText(c.name)}">`)
        .join('');

      if (mode === 'edit' && id) {
        const todo = State.todos.find(t => t.id === id);
        if (!todo) return;
        title.textContent = 'タスクを編集';
        document.getElementById('form-title').value    = todo.title;
        document.getElementById('form-notes').value    = todo.notes;
        document.getElementById('form-priority').value = todo.priority;
        document.getElementById('form-due').value      = todo.dueDate || '';
        document.getElementById('form-category').value = todo.category;
      } else {
        title.textContent = '新規タスク';
        // フィルターされているカテゴリーがあればデフォルトにセット
        if (State.ui.filterCategory) {
          document.getElementById('form-category').value = State.ui.filterCategory;
        }
      }

      modal.showModal();
      requestAnimationFrame(() => {
        document.getElementById('form-title').focus();
      });
    },

    close() {
      const modal = document.getElementById('todo-modal');
      modal.close();
      if (this._prevFocus && this._prevFocus.focus) {
        this._prevFocus.focus();
      }
    },

    save() {
      const titleEl = document.getElementById('form-title');
      const title   = titleEl.value.trim();
      const errEl   = document.getElementById('title-error');

      if (!title) {
        errEl.textContent = 'タイトルを入力してください';
        titleEl.focus();
        return;
      }

      errEl.textContent = '';

      const fields = {
        title,
        notes:    document.getElementById('form-notes').value.trim(),
        priority: document.getElementById('form-priority').value,
        dueDate:  document.getElementById('form-due').value || null,
        category: (document.getElementById('form-category').value.trim()) || 'Inbox',
      };

      if (this._mode === 'edit' && this._editId) {
        Todo.update(this._editId, fields);
      } else {
        const todo = Todo.create(fields);
        // 追加アニメーション
        requestAnimationFrame(() => {
          const row = document.querySelector(`[data-id="${todo.id}"]`);
          if (row) row.classList.add('todo-row--new');
        });
      }

      this.close();
    },
  };

  /* ----------------------------------------------------------
     DragModule — HTML5 drag-and-drop
  ---------------------------------------------------------- */
  const Drag = {
    _dragId:   null,
    _dragEl:   null,
    isDragging: false,

    onStart(e, el) {
      if (State.ui.sort !== 'order') { e.preventDefault(); return; }
      this._dragId = el.dataset.id;
      this._dragEl = el;
      this.isDragging = true;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', this._dragId);
      // ゴーストをほぼ見えなくする
      setTimeout(() => { if (el) el.classList.add('is-dragging'); }, 0);
    },

    onEnd(e, el) {
      this.isDragging = false;
      el.classList.remove('is-dragging');
      this._dragId = null;
      // すべてのドロップインジケーターをクリア
      document.querySelectorAll('.todo-row').forEach(r => {
        r.classList.remove('is-drag-over-top', 'is-drag-over-bottom');
      });
    },

    onOver(e, targetEl) {
      if (!this._dragId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';

      document.querySelectorAll('.todo-row').forEach(r => {
        r.classList.remove('is-drag-over-top', 'is-drag-over-bottom');
      });

      if (targetEl.dataset.id === this._dragId) return;

      const rect = targetEl.getBoundingClientRect();
      const mid  = rect.top + rect.height / 2;
      if (e.clientY < mid) {
        targetEl.classList.add('is-drag-over-top');
      } else {
        targetEl.classList.add('is-drag-over-bottom');
      }
    },

    onDrop(e, targetEl) {
      e.preventDefault();
      if (!this._dragId) return;
      if (targetEl.dataset.id === this._dragId) return;

      const isTop = targetEl.classList.contains('is-drag-over-top');
      document.querySelectorAll('.todo-row').forEach(r => {
        r.classList.remove('is-drag-over-top', 'is-drag-over-bottom');
      });

      // visible list の順序で隣接要素を特定
      const visible = Filter.getVisible();
      const targetIdx = visible.findIndex(t => t.id === targetEl.dataset.id);
      if (targetIdx < 0) return;

      let prevOrder, nextOrder;
      if (isTop) {
        const prev = visible[targetIdx - 1];
        prevOrder = prev ? prev.order : 0;
        nextOrder = visible[targetIdx].order;
      } else {
        const next = visible[targetIdx + 1];
        prevOrder = visible[targetIdx].order;
        nextOrder = next ? next.order : prevOrder + 2;
      }

      const newOrder = (prevOrder + nextOrder) / 2;
      Todo.reorder(this._dragId, newOrder);
    },
  };

  /* ----------------------------------------------------------
     InlineEditModule
  ---------------------------------------------------------- */
  const InlineEdit = {
    _el: null,
    _original: '',

    start(titleEl, id) {
      if (Drag.isDragging) return;
      this._el       = titleEl;
      this._original = titleEl.textContent;
      titleEl.contentEditable = 'true';
      titleEl.setAttribute('data-editing-id', id);

      // カーソルを末尾に
      const range = document.createRange();
      range.selectNodeContents(titleEl);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    },

    commit(titleEl) {
      const id    = titleEl.dataset.editingId;
      const value = (titleEl.textContent || '').trim();
      titleEl.contentEditable = 'false';
      titleEl.removeAttribute('data-editing-id');
      this._el = null;

      if (!id) return;
      if (!value) {
        // 空なら元に戻す
        titleEl.textContent = this._original;
        return;
      }
      Todo.update(id, { title: value });
    },

    cancel(titleEl) {
      titleEl.contentEditable = 'false';
      titleEl.removeAttribute('data-editing-id');
      titleEl.textContent = this._original;
      this._el = null;
    },
  };

  /* ----------------------------------------------------------
     RenderModule
  ---------------------------------------------------------- */
  const Render = {
    render() {
      this.renderSidebar();
      this.renderStats();
      this.renderList();
    },

    renderSidebar() {
      // フィルターボタンのアクティブ状態
      document.querySelectorAll('[data-filter-status]').forEach(btn => {
        btn.classList.toggle('is-active', btn.dataset.filterStatus === State.ui.filterStatus);
      });

      // カウント
      const counts = Filter.getCounts();
      const setCount = (id, n) => {
        const el = document.getElementById(id);
        if (el) el.textContent = n > 0 ? n : '';
      };
      setCount('count-all',       counts.all);
      setCount('count-active',    counts.active);
      setCount('count-completed', counts.completed);
      setCount('count-today',     counts.today);
      setCount('count-overdue',   counts.overdue);

      // カテゴリーリスト
      const catList = document.getElementById('category-list');
      if (!catList) return;

      catList.innerHTML = State.categories.map(cat => {
        const isActive = State.ui.filterCategory === cat.name;
        const count    = State.todos.filter(t => t.category === cat.name).length;
        return `<div class="cat-item${isActive ? ' is-active' : ''}"
                     data-cat="${sanitizeText(cat.name)}" role="listitem">
          <span class="cat-dot" style="background:${cat.color}"></span>
          <span class="cat-item__name">${sanitizeText(cat.name)}</span>
          <span class="cat-item__count">${count || ''}</span>
          ${cat.name !== 'Inbox' ? `<button class="cat-item__del" data-del-cat="${sanitizeText(cat.name)}" aria-label="${sanitizeText(cat.name)}を削除">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>` : ''}
        </div>`;
      }).join('');
    },

    renderStats() {
      const bar    = document.getElementById('stats-bar');
      if (!bar) return;
      const counts = Filter.getCounts();

      const parts = [];
      parts.push(`<span class="stats-bar__item">${counts.all} タスク</span>`);
      if (counts.active > 0)
        parts.push(`<span class="stats-bar__item">${counts.active} 未完了</span>`);
      if (counts.completed > 0)
        parts.push(`<span class="stats-bar__item">${counts.completed} 完了</span>`);
      if (counts.today > 0)
        parts.push(`<span class="stats-bar__item stats-bar__item--warning">今日期限 ${counts.today}</span>`);
      if (counts.overdue > 0)
        parts.push(`<span class="stats-bar__item stats-bar__item--danger">期限切れ ${counts.overdue}</span>`);

      bar.innerHTML = parts.join('<span style="color:var(--border-2)">·</span>');
    },

    renderList() {
      const list     = document.getElementById('todo-list');
      const emptyEl  = document.getElementById('empty-state');
      const emptySub = document.getElementById('empty-state-sub');
      const visible  = Filter.getVisible();

      // 現在のDOM行マップ
      const existing = new Map();
      list.querySelectorAll('.todo-row').forEach(el => {
        existing.set(el.dataset.id, el);
      });

      // セパレーター情報
      const activeTodos    = visible.filter(t => !t.completed);
      const completedTodos = visible.filter(t =>  t.completed);

      // 削除不要な行
      const keepIds = new Set(visible.map(t => t.id));
      existing.forEach((el, id) => {
        if (!keepIds.has(id)) el.remove();
      });

      // セパレーターも一旦削除
      list.querySelectorAll('.section-sep').forEach(el => el.remove());

      // 空状態
      if (visible.length === 0) {
        emptyEl.hidden = false;
        emptyEl.removeAttribute('aria-hidden');
        if (State.ui.search) {
          emptySub.textContent = `"${State.ui.search}" に一致するタスクがありません`;
        } else if (State.ui.filterStatus !== 'all') {
          emptySub.textContent = 'このフィルターに一致するタスクがありません';
        } else {
          emptySub.textContent = 'Nキーまたはボタンでタスクを追加';
        }
        return;
      }

      emptyEl.hidden = true;
      emptyEl.setAttribute('aria-hidden', 'true');

      // 未完了行をrenderして追加
      activeTodos.forEach(todo => {
        const el = this._renderRow(todo, existing);
        list.appendChild(el);
      });

      // 完了済みセクション
      if (completedTodos.length > 0) {
        const sep = document.createElement('div');
        sep.className = 'section-sep';
        sep.innerHTML = `<span class="section-sep__label">完了済み</span>
          <span class="section-sep__line"></span>
          <span class="section-sep__toggle">${completedTodos.length}</span>`;
        list.appendChild(sep);

        if (!State.ui.completedCollapsed) {
          completedTodos.forEach(todo => {
            const el = this._renderRow(todo, existing);
            list.appendChild(el);
          });
        }
      }
    },

    _renderRow(todo, existing) {
      const tpl = document.getElementById('todo-row-tpl');
      let el = existing.get(todo.id);
      let isNew = false;

      if (!el) {
        el = tpl.content.cloneNode(true).querySelector('.todo-row');
        el.dataset.id = todo.id;
        this._attachRowEvents(el);
        isNew = true;
      }

      // 状態クラス
      el.classList.toggle('todo-row--done', todo.completed);
      el.dataset.priority = todo.priority;

      // チェックボックス
      const cb = el.querySelector('.todo-checkbox');
      cb.setAttribute('aria-label', todo.completed ? '未完了に戻す' : '完了としてマーク');
      cb.setAttribute('aria-pressed', todo.completed ? 'true' : 'false');

      // タイトル
      const titleEl = el.querySelector('.todo-title');
      if (titleEl.contentEditable !== 'true') {
        titleEl.textContent = todo.title;
        titleEl.setAttribute('aria-label', `${todo.title}（ダブルクリックで編集）`);
      }

      // メモ
      const notesEl = el.querySelector('[data-field="notes"]');
      notesEl.textContent = todo.notes;

      // 優先度バッジ
      const priBadge = el.querySelector('[data-field="priority"]');
      if (todo.priority !== 'none') {
        const labels = { high: '高', medium: '中', low: '低' };
        priBadge.textContent = labels[todo.priority] || '';
        priBadge.className = `priority-badge priority-badge--${todo.priority}`;
        priBadge.hidden = false;
      } else {
        priBadge.hidden = true;
      }

      // 期限バッジ
      const dueBadge = el.querySelector('[data-field="due"]');
      if (todo.dueDate) {
        dueBadge.hidden = false;
        const cls = isToday(todo.dueDate)   ? 'due-badge--today'
                  : isOverdue(todo.dueDate) ? 'due-badge--overdue'
                  : '';
        dueBadge.className = `due-badge${cls ? ' ' + cls : ''}`;
        dueBadge.textContent = isToday(todo.dueDate)   ? '今日'
                             : isOverdue(todo.dueDate) ? '期限切れ ' + formatDate(todo.dueDate)
                             : formatDate(todo.dueDate);
      } else {
        dueBadge.hidden = true;
      }

      // カテゴリーバッジ
      const catBadge = el.querySelector('[data-field="category"]');
      if (todo.category && todo.category !== 'Inbox') {
        catBadge.hidden = false;
        const color = getCategoryColor(todo.category);
        catBadge.innerHTML = `<span class="cat-badge__dot" style="background:${color}"></span>${sanitizeText(todo.category)}`;
      } else {
        catBadge.hidden = true;
      }

      // ドラッグハンドル（手動ソート時のみ有効）
      const handle = el.querySelector('.drag-handle');
      handle.style.display = State.ui.sort === 'order' ? '' : 'none';

      return el;
    },

    _attachRowEvents(el) {
      // ドラッグ
      el.addEventListener('dragstart', e => Drag.onStart(e, el));
      el.addEventListener('dragend',   e => Drag.onEnd(e, el));
      el.addEventListener('dragover',  e => Drag.onOver(e, el));
      el.addEventListener('drop',      e => Drag.onDrop(e, el));

      // イベント委譲（クリック）
      el.addEventListener('click', e => {
        const action = e.target.closest('[data-action]')?.dataset.action;
        if (!action) return;

        const id = el.dataset.id;

        if (action === 'toggle') {
          // アニメーション
          el.classList.add('todo-row--completing');
          setTimeout(() => el.classList.remove('todo-row--completing'), 300);
          Todo.toggle(id);
        } else if (action === 'edit') {
          Modal.open('edit', id);
        } else if (action === 'delete') {
          Todo.remove(id);
        }
      });

      // インライン編集（ダブルクリック）
      const titleEl = el.querySelector('.todo-title');
      titleEl.addEventListener('dblclick', () => {
        InlineEdit.start(titleEl, el.dataset.id);
      });

      titleEl.addEventListener('keydown', e => {
        if (e.key === 'Enter' && titleEl.contentEditable === 'true') {
          e.preventDefault();
          InlineEdit.commit(titleEl);
        }
        if (e.key === 'Escape' && titleEl.contentEditable === 'true') {
          e.preventDefault();
          InlineEdit.cancel(titleEl);
        }
      });

      titleEl.addEventListener('blur', () => {
        if (titleEl.contentEditable === 'true') {
          InlineEdit.commit(titleEl);
        }
      });
    },
  };

  /* ----------------------------------------------------------
     キーボードショートカット
  ---------------------------------------------------------- */
  const Keyboard = {
    init() {
      document.addEventListener('keydown', e => {
        const tag      = document.activeElement?.tagName;
        const inInput  = ['INPUT','TEXTAREA','SELECT'].includes(tag)
                      || document.activeElement?.contentEditable === 'true';

        // Escape: モーダルを閉じる / 検索クリア / スナックバーを閉じる
        if (e.key === 'Escape') {
          const modal = document.getElementById('todo-modal');
          if (modal.open) { Modal.close(); return; }
          if (State.ui.search) {
            State.ui.search = '';
            document.getElementById('search-input').value = '';
            Render.render();
            return;
          }
          Undo.dismiss();
          return;
        }

        // 入力中は他のショートカットを無視
        if (inInput) return;

        // n: 新規タスク
        if (e.key === 'n' || e.key === 'N') {
          e.preventDefault();
          Modal.open('create');
          return;
        }

        // /: 検索にフォーカス
        if (e.key === '/') {
          e.preventDefault();
          document.getElementById('search-input').focus();
          return;
        }

        // Ctrl+Z: アンドゥ
        if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
          e.preventDefault();
          Undo.undo();
          return;
        }
      });
    },
  };

  /* ----------------------------------------------------------
     イベントセットアップ
  ---------------------------------------------------------- */
  function setupEvents() {
    // 新規ボタン
    document.getElementById('new-todo-btn').addEventListener('click', () => {
      Modal.open('create');
    });

    // 空状態ボタン
    document.getElementById('todo-list').addEventListener('click', e => {
      if (e.target.closest('[data-action="new-todo"]')) Modal.open('create');
    });
    document.getElementById('empty-state').addEventListener('click', e => {
      if (e.target.closest('[data-action="new-todo"]')) Modal.open('create');
    });

    // モーダル: フォーム送信
    document.getElementById('todo-form').addEventListener('submit', e => {
      e.preventDefault();
      Modal.save();
    });

    // モーダル: 閉じるボタン
    document.getElementById('modal-close').addEventListener('click', () => Modal.close());
    document.getElementById('modal-cancel').addEventListener('click', () => Modal.close());

    // モーダル: バックドロップクリックで閉じる
    document.getElementById('todo-modal').addEventListener('click', e => {
      if (e.target.classList.contains('modal__backdrop')) Modal.close();
    });

    // テーマトグル
    document.getElementById('theme-toggle').addEventListener('click', () => Theme.toggle());

    // 検索
    document.getElementById('search-input').addEventListener('input', debounce(e => {
      State.ui.search = e.target.value;
      Storage.save();
      Render.render();
    }, 150));

    // ソート切替
    document.getElementById('sort-select').addEventListener('change', e => {
      State.ui.sort = e.target.value;
      Storage.save();
      Render.render();
    });

    // サイドバーフィルターボタン（イベント委譲）
    document.querySelector('.sidebar__nav').addEventListener('click', e => {
      const btn = e.target.closest('[data-filter-status]');
      if (!btn) return;
      State.ui.filterStatus  = btn.dataset.filterStatus;
      State.ui.filterCategory = null;
      Storage.save();
      Render.render();
      // モバイルでサイドバーを閉じる
      if (window.innerWidth < 641) closeSidebar();
    });

    // カテゴリーリスト（イベント委譲）
    document.getElementById('category-list').addEventListener('click', e => {
      // 削除ボタン
      const delBtn = e.target.closest('[data-del-cat]');
      if (delBtn) {
        e.stopPropagation();
        if (confirm(`「${delBtn.dataset.delCat}」を削除しますか？\nタスクはInboxに移動されます。`)) {
          Category.remove(delBtn.dataset.delCat);
        }
        return;
      }

      // カテゴリー選択
      const item = e.target.closest('[data-cat]');
      if (!item) return;
      const cat = item.dataset.cat;
      if (State.ui.filterCategory === cat) {
        State.ui.filterCategory = null;
      } else {
        State.ui.filterCategory = cat;
        State.ui.filterStatus   = 'all';
      }
      Storage.save();
      Render.render();
      if (window.innerWidth < 641) closeSidebar();
    });

    // カテゴリー追加
    document.getElementById('add-category-btn').addEventListener('click', () => {
      const wrap = document.getElementById('category-input-wrap');
      const inp  = document.getElementById('category-input');
      wrap.hidden = false;
      inp.value   = '';
      inp.focus();
    });

    document.getElementById('category-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        const val = e.target.value.trim();
        if (val) Category.add(val);
        document.getElementById('category-input-wrap').hidden = true;
      }
      if (e.key === 'Escape') {
        document.getElementById('category-input-wrap').hidden = true;
      }
    });

    document.getElementById('category-input').addEventListener('blur', () => {
      const inp  = document.getElementById('category-input');
      const val  = inp.value.trim();
      if (val) Category.add(val);
      document.getElementById('category-input-wrap').hidden = true;
    });

    // スナックバー
    document.getElementById('snackbar-undo').addEventListener('click', () => Undo.undo());
    document.getElementById('snackbar-close').addEventListener('click', () => Undo.dismiss());

    // 完了セクションのセパレーター（クリックで折りたたみ）
    document.getElementById('todo-list').addEventListener('click', e => {
      if (e.target.closest('.section-sep')) {
        State.ui.completedCollapsed = !State.ui.completedCollapsed;
        Render.renderList();
      }
    });

    // ハンバーガーメニュー（モバイル）
    document.getElementById('sidebar-toggle').addEventListener('click', toggleSidebar);
    document.getElementById('sidebar-overlay').addEventListener('click', closeSidebar);

    // モーダルの Escape はネイティブ <dialog> が処理するが、
    // キャンセル処理はKeyboard.init()でも行う
    document.getElementById('todo-modal').addEventListener('close', () => {
      // dialog要素のcloseイベント
    });

    // ソート select の初期値
    document.getElementById('sort-select').value = State.ui.sort;

    // テーマラベル初期化
    const label = document.getElementById('theme-label');
    if (label) label.textContent = State.ui.theme === 'dark' ? 'ダークモード' : 'ライトモード';
  }

  /* ----------------------------------------------------------
     モバイルサイドバー開閉
  ---------------------------------------------------------- */
  function toggleSidebar() {
    const sidebar  = document.getElementById('sidebar');
    const overlay  = document.getElementById('sidebar-overlay');
    const btn      = document.getElementById('sidebar-toggle');
    const isOpen   = sidebar.classList.contains('is-open');
    sidebar.classList.toggle('is-open', !isOpen);
    overlay.classList.toggle('is-active', !isOpen);
    btn.setAttribute('aria-expanded', !isOpen ? 'true' : 'false');
  }

  function closeSidebar() {
    const sidebar = document.getElementById('sidebar');
    const overlay = document.getElementById('sidebar-overlay');
    const btn     = document.getElementById('sidebar-toggle');
    sidebar.classList.remove('is-open');
    overlay.classList.remove('is-active');
    btn.setAttribute('aria-expanded', 'false');
  }

  /* ----------------------------------------------------------
     初期化
  ---------------------------------------------------------- */
  function init() {
    Storage.load();

    // テーマ適用（headのインラインスクリプトでも行うが念のため）
    document.documentElement.setAttribute('data-theme', State.ui.theme);

    // 既存の検索値を復元
    document.getElementById('search-input').value = State.ui.search || '';
    document.getElementById('sort-select').value  = State.ui.sort   || 'order';

    setupEvents();
    Keyboard.init();
    Render.render();

    console.info(
      '%c TODO App %c 起動完了 ',
      'background:#6366f1;color:#fff;padding:2px 4px;border-radius:3px 0 0 3px;font-weight:bold',
      'background:#22c55e;color:#fff;padding:2px 4px;border-radius:0 3px 3px 0',
    );
  }

  // DOM Ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
