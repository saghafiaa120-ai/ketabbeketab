/* =========================================================
   باشگاه خوانندگان — بخش گفت‌وگو (چت)
   ---------------------------------------------------------
   هر گفت‌وگو به یک درخواست امانت/خرید گره خورده است؛ پس:
     • فهرست گفت‌وگوها از /api/chats می‌آید،
     • پیام‌ها از /api/requests/<id>/chat (GET/POST)،
     • باز کردن هر گفت‌وگو، پیام‌های طرف مقابل را «خوانده» می‌کند.
   اگر درخواست به وضعیت پایانی برسد، سرور پیام‌ها را پاک می‌کند و
   همین صفحه با پیام «گفت‌وگو بسته شد» فرم ارسال را می‌بندد.
========================================================= */
(function () {
    'use strict';

    const POLL_CHAT_MS = 6000;
    const POLL_LIST_MS = 20000;
    const MAX_LEN = 1000;

    const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
    const toFa = (value) => String(value).replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
    const el = (id) => document.getElementById(id);

    const state = {
        me: null,
        panel: 'loans',
        chats: [],
        activeId: null,
        chat: null,
        signature: '',
        chatTimer: null,
        listTimer: null,
        sending: false,
        // باشگاه عمومی
        loungeMessages: [],
        loungeLastId: 0,
        loungeTotal: 0,
        loungeTimer: null,
        loungeLoaded: false,
        loungeSending: false,
    };

    /* ---------- کمک‌کننده‌های زمان ---------- */
    function faClock(iso) {
        if (!iso) return '';
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '';
        try {
            return toFa(new Intl.DateTimeFormat('fa-IR', { hour: '2-digit', minute: '2-digit' }).format(date));
        } catch (error) {
            return '';
        }
    }

    function faDayLabel(iso) {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return '';
        const today = new Date();
        const sameDay = date.toDateString() === today.toDateString();
        if (sameDay) return 'امروز';
        const yesterday = new Date(today.getTime() - 86400000);
        if (date.toDateString() === yesterday.toDateString()) return 'دیروز';
        try {
            return new Intl.DateTimeFormat('fa-IR', { weekday: 'long', day: 'numeric', month: 'long' }).format(date);
        } catch (error) {
            return '';
        }
    }

    function relativeTime(iso) {
        if (!iso) return '';
        const then = new Date(iso);
        if (Number.isNaN(then.getTime())) return '';
        const minutes = Math.round((Date.now() - then.getTime()) / 60000);
        if (minutes < 1) return 'همین حالا';
        if (minutes < 60) return toFa(minutes) + ' دقیقه پیش';
        const hours = Math.round(minutes / 60);
        if (hours < 24) return toFa(hours) + ' ساعت پیش';
        const days = Math.round(hours / 24);
        if (days < 7) return toFa(days) + ' روز پیش';
        try {
            return new Intl.DateTimeFormat('fa-IR', { day: 'numeric', month: 'short' }).format(then);
        } catch (error) {
            return '';
        }
    }

    /* ---------- اعلان کوتاه ---------- */
    let toastBox = null;
    function toast(message, isError = false) {
        if (!toastBox) {
            toastBox = document.createElement('div');
            toastBox.className = 'club-toast';
            document.body.appendChild(toastBox);
        }
        const item = document.createElement('p');
        item.className = 'club-toast-item' + (isError ? ' is-error' : '');
        item.textContent = message;
        toastBox.appendChild(item);
        setTimeout(() => item.classList.add('is-out'), 3200);
        setTimeout(() => item.remove(), 3800);
    }

    /* ---------- درخواست به API ---------- */
    async function api(url, options = {}) {
        const response = await fetch(url, {
            credentials: 'same-origin',
            headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
            ...options,
        });
        let data = {};
        try {
            data = await response.json();
        } catch (error) {
            data = {};
        }
        return { ok: response.ok, status: response.status, data };
    }

    /* ---------- نمایش حالت‌ها ---------- */
    function showState(name) {
        const guest = el('club-guest');
        const tabs = el('club-tabs');
        const chip = el('club-chip');

        if (name === 'guest') {
            // مهمان: هیچ‌کدام از دو بخش باز نیست.
            if (guest) guest.hidden = false;
            if (tabs) tabs.hidden = true;
            if (chip) chip.style.display = 'none';
            const loans = el('panel-loans');
            const lounge = el('panel-lounge');
            if (loans) loans.hidden = true;
            if (lounge) lounge.hidden = true;
            stopChatPolling();
            stopLoungePolling();
            return;
        }

        if (guest) guest.hidden = true;
        if (tabs) tabs.hidden = false;
        if (chip) chip.style.display = '';

        const states = {
            loading: el('club-loading'),
            empty: el('club-no-chats'),
        };
        Object.entries(states).forEach(([key, node]) => {
            if (node) node.hidden = key !== name;
        });
        const layout = el('club-layout');
        if (layout) layout.hidden = name !== 'layout';
    }

    function showLayout() {
        showState('layout');
    }

    /* ---------- تب‌ها: گفت‌وگوهای امانت / باشگاه عمومی ---------- */
    function switchPanel(name) {
        const loans = el('panel-loans');
        const lounge = el('panel-lounge');
        if (loans) loans.hidden = name !== 'loans';
        if (lounge) lounge.hidden = name !== 'lounge';

        document.querySelectorAll('.club-tab').forEach((tab) => {
            const active = tab.dataset.panel === name;
            tab.classList.toggle('is-active', active);
            tab.setAttribute('aria-selected', String(active));
        });
        state.panel = name;

        if (name === 'lounge') {
            // باشگاه عمومی تک‌ستونه است؛ حالت تمرکز موبایل برای گفت‌وگوی امانت است.
            document.body.classList.remove('is-chatting');
            stopChatPolling();
            startLounge();
        } else {
            stopLoungePolling();
            if (state.activeId) {
                document.body.classList.add('is-chatting');
                startChatPolling();
            }
        }

        if (window.history && window.history.replaceState) {
            const url = new URL(window.location.href);
            if (name === 'lounge') {
                url.searchParams.delete('request');
                url.hash = 'lounge';
            } else if (url.hash === '#lounge') {
                url.hash = '';
            }
            window.history.replaceState({}, '', url);
        }
    }

    function initTabs() {
        document.querySelectorAll('.club-tab').forEach((tab) => {
            tab.addEventListener('click', () => switchPanel(tab.dataset.panel));
        });
        document.querySelectorAll('[data-goto-panel]').forEach((button) => {
            button.addEventListener('click', () => switchPanel(button.dataset.gotoPanel));
        });
    }

    function paintUnread(total) {
        const label = el('unread-total');
        const chip = el('club-chip');
        if (label) {
            label.textContent = total ? `${toFa(total)} پیام خوانده‌نشده` : 'همه پیام‌ها خوانده شده';
        }
        if (chip) chip.classList.toggle('has-unread', Boolean(total));

        // نشان کوچک روی تب گفت‌وگوهای امانت، برای وقتی کاربر در باشگاه عمومی است.
        const tabCount = el('loans-tab-count');
        if (tabCount) {
            tabCount.textContent = toFa(total);
            tabCount.hidden = !total;
        }

        const navLink = document.querySelector('.nav-links a[href*="community"]');
        if (navLink) {
            let badge = navLink.querySelector('.nav-chat-badge');
            if (total) {
                if (!badge) {
                    badge = document.createElement('span');
                    badge.className = 'nav-chat-badge';
                    navLink.appendChild(badge);
                }
                badge.textContent = toFa(total);
            } else if (badge) {
                badge.remove();
            }
        }
    }

    /* ---------- فهرست گفت‌وگوها ---------- */
    function coverNode(chat) {
        if (chat.coverUrl) {
            const img = document.createElement('img');
            img.className = 'chat-item-cover';
            img.src = chat.coverUrl;
            img.alt = chat.bookTitle || '';
            img.loading = 'lazy';
            img.addEventListener('error', () => {
                const fallback = document.createElement('span');
                fallback.className = 'chat-item-cover';
                fallback.textContent = (chat.bookTitle || '؟').trim().charAt(0);
                img.replaceWith(fallback);
            });
            return img;
        }
        const box = document.createElement('span');
        box.className = 'chat-item-cover';
        box.textContent = (chat.bookTitle || '؟').trim().charAt(0);
        return box;
    }

    function chatItem(chat) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-item';
        button.dataset.requestId = String(chat.requestId);
        if (chat.requestId === state.activeId) button.classList.add('is-active');
        if (chat.unread) button.classList.add('is-unread');

        const body = document.createElement('div');
        body.className = 'chat-item-body';

        const name = document.createElement('span');
        name.className = 'chat-item-name';
        name.textContent = chat.peerName || 'کاربر';

        const book = document.createElement('span');
        book.className = 'chat-item-book';
        book.textContent = chat.bookTitle || '';

        const last = document.createElement('span');
        last.className = 'chat-item-last';
        last.textContent = chat.lastMessage
            ? (chat.lastSenderIsMe ? 'شما: ' : '') + chat.lastMessage
            : 'هنوز پیامی رد و بدل نشده';

        body.append(name, book, last);

        const side = document.createElement('div');
        side.className = 'chat-item-side';

        const time = document.createElement('span');
        time.className = 'chat-item-time';
        time.textContent = relativeTime(chat.lastAt);
        side.appendChild(time);

        if (chat.unread) {
            const badge = document.createElement('span');
            badge.className = 'chat-unread';
            badge.textContent = toFa(chat.unread);
            side.appendChild(badge);
        }

        button.append(coverNode(chat), body, side);
        button.addEventListener('click', () => openChat(chat.requestId));
        return button;
    }

    function renderList() {
        const list = el('chat-list');
        if (!list) return;
        list.textContent = '';

        if (!state.chats.length) {
            const empty = document.createElement('p');
            empty.className = 'chat-list-empty';
            empty.textContent = 'گفت‌وگوی فعالی نداری.';
            list.appendChild(empty);
            return;
        }

        state.chats.forEach((chat) => list.appendChild(chatItem(chat)));
    }

    async function loadChats({ silent = false } = {}) {
        const result = await api('/api/chats');
        if (result.status === 401) {
            state.me = null;
            showState('guest');
            return;
        }
        if (!result.ok) {
            if (!silent) {
                showState('empty');
                toast(result.data.error || 'دریافت گفت‌وگوها انجام نشد.', true);
            }
            return;
        }

        state.chats = result.data.chats || [];
        paintUnread(result.data.unreadTotal || 0);

        if (!state.chats.length) {
            showState('empty');
            return;
        }

        showLayout();
        renderList();

        if (state.activeId && !state.chats.some((chat) => chat.requestId === state.activeId)) {
            // درخواست از حالت باز خارج شده؛ گفت‌وگو بسته شده است.
            closeChatWindow();
        }
    }

    /* ---------- پنجرهٔ گفت‌وگو ---------- */
    function setHeader(chat) {
        const name = el('chat-peer-name');
        const meta = el('chat-peer-meta');
        if (name) name.textContent = chat.peerName || 'گفت‌وگو';
        if (meta) {
            meta.textContent = chat.bookTitle
                ? `دربارهٔ «${chat.bookTitle}» · ${chat.statusLabel || ''}`
                : (chat.statusLabel || '');
        }

        const head = el('chat-head');
        if (!head) return;
        let chip = head.querySelector('.chat-status');
        if (!chip) {
            chip = document.createElement('span');
            chip.className = 'chat-status';
            head.appendChild(chip);
        }
        chip.textContent = chat.statusLabel || '';
        chip.classList.toggle('is-final', !chat.canSend && chat.role !== 'admin');
    }

    function messageNode(message, chat) {
        const row = document.createElement('div');
        row.className = 'chat-msg ' + (message.isMine ? 'is-mine' : 'is-theirs');
        if (message.pending) row.classList.add('is-pending');
        if (message.failed) row.classList.add('is-failed');

        if (!message.isMine && chat.role === 'admin') {
            const who = document.createElement('span');
            who.className = 'chat-msg-who';
            who.textContent = message.senderName || '';
            row.appendChild(who);
        }

        const bubble = document.createElement('div');
        bubble.className = 'chat-msg-bubble';
        bubble.textContent = message.message;

        const time = document.createElement('span');
        time.className = 'chat-msg-time';
        time.textContent = message.failed
            ? 'ارسال نشد'
            : (faClock(message.createdAt) + (message.pending ? ' · در حال ارسال' : ''));

        row.append(bubble, time);
        return row;
    }

    function renderMessages(chat) {
        const body = el('chat-body');
        if (!body) return;

        const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 90;
        body.textContent = '';

        if (!chat.messages.length) {
            const empty = document.createElement('p');
            empty.className = 'chat-body-empty';
            empty.textContent = chat.canSend
                ? 'هنوز پیامی نیست. برای هماهنگی تحویل، اولین پیام را بنویس.'
                : 'پیامی در این گفت‌وگو ثبت نشده است.';
            body.appendChild(empty);
        } else {
            let lastDay = '';
            chat.messages.forEach((message) => {
                const day = faDayLabel(message.createdAt);
                if (day && day !== lastDay) {
                    const sep = document.createElement('span');
                    sep.className = 'chat-day';
                    sep.textContent = day;
                    body.appendChild(sep);
                    lastDay = day;
                }
                body.appendChild(messageNode(message, chat));
            });
        }

        if (nearBottom || chat.messages.some((message) => message.pending)) {
            body.scrollTop = body.scrollHeight;
        }
    }

    function setComposer(chat) {
        const form = el('chat-form');
        const hint = el('chat-hint');
        const lock = el('chat-lock');
        const head = el('chat-head');

        let adminBanner = head ? head.querySelector('.chat-admin-note') : null;

        if (form) form.hidden = !chat.canSend;
        if (hint) hint.hidden = !chat.canSend;

        if (lock) {
            if (chat.canSend) {
                lock.hidden = true;
                lock.classList.remove('is-admin');
                lock.textContent = '';
            } else if (chat.role === 'admin') {
                lock.hidden = false;
                lock.classList.add('is-admin');
                lock.textContent = 'حالت مدیر: این گفت‌وگو فقط برای بازبینی نمایش داده می‌شود و امکان ارسال پیام نداری.';
            } else {
                lock.hidden = false;
                lock.classList.remove('is-admin');
                lock.textContent = 'این گفت‌وگو بسته شده است؛ با پایان امانت/خرید، پیام‌ها پاک می‌شوند.';
            }
        }

        if (adminBanner) adminBanner.remove();
    }

    function closeChatWindow() {
        state.activeId = null;
        state.chat = null;
        state.signature = '';
        stopChatPolling();

        const layout = el('club-layout');
        if (layout) layout.classList.remove('is-chatting');
        document.body.classList.remove('is-chatting');

        const name = el('chat-peer-name');
        const meta = el('chat-peer-meta');
        if (name) name.textContent = 'یک گفت‌وگو را انتخاب کن';
        if (meta) meta.textContent = '—';

        const head = el('chat-head');
        const chip = head ? head.querySelector('.chat-status') : null;
        if (chip) chip.remove();

        const body = el('chat-body');
        if (body) {
            body.textContent = '';
            const placeholder = document.createElement('p');
            placeholder.className = 'chat-placeholder';
            placeholder.textContent = 'از فهرست سمت راست یک گفت‌وگو انتخاب کن.';
            body.appendChild(placeholder);
        }

        const form = el('chat-form');
        if (form) form.hidden = true;
        const hint = el('chat-hint');
        if (hint) hint.hidden = true;
        const lock = el('chat-lock');
        if (lock) lock.hidden = true;

        renderList();
    }

    async function openChat(requestId, { silent = false } = {}) {
        state.activeId = requestId;
        const layout = el('club-layout');
        if (layout) layout.classList.add('is-chatting');
        // در موبایل حالت «تمرکز روی چت» را فعال می‌کند (سرصفحه پنهان می‌شود).
        document.body.classList.add('is-chatting');
        renderList();

        if (!silent) {
            const body = el('chat-body');
            if (body) {
                body.textContent = '';
                const loading = document.createElement('p');
                loading.className = 'chat-placeholder';
                loading.textContent = 'در حال بارگذاری گفت‌وگو…';
                body.appendChild(loading);
            }
        }

        const result = await api(`/api/requests/${requestId}/chat`);
        if (state.activeId !== requestId) return; // کاربر گفت‌وگوی دیگری را باز کرده است

        if (result.status === 401) {
            showState('guest');
            return;
        }
        if (!result.ok) {
            if (result.status === 403) {
                closeChatWindow();
                toast(result.data.error || 'این گفت‌وگو بسته شده است.', true);
                await loadChats({ silent: true });
                return;
            }
            if (!silent) toast(result.data.error || 'دریافت گفت‌وگو انجام نشد.', true);
            return;
        }

        const chat = result.data;
        const signature = chat.messages.map((message) => message.id).join(',');
        const changed = signature !== state.signature;
        state.chat = chat;
        state.signature = signature;

        setHeader(chat);
        setComposer(chat);
        if (changed) renderMessages(chat);

        // پیام‌های خوانده‌شده، نشان فهرست را هم صفر می‌کنند.
        const item = state.chats.find((entry) => entry.requestId === requestId);
        if (item && item.unread) {
            item.unread = 0;
            const total = state.chats.reduce((sum, entry) => sum + (entry.unread || 0), 0);
            paintUnread(total);
            renderList();
        }

        if (window.history && window.history.replaceState) {
            const url = new URL(window.location.href);
            url.searchParams.set('request', String(requestId));
            window.history.replaceState({}, '', url);
        }

        startChatPolling();
    }

    /* ---------- ارسال پیام ---------- */
    function appendLocalMessage(message) {
        if (!state.chat) return;
        state.chat.messages.push(message);
        renderMessages(state.chat);
    }

    async function sendMessage(text) {
        if (!state.chat || state.sending) return;
        const requestId = state.chat.requestId;
        const trimmed = text.trim().slice(0, MAX_LEN);
        if (!trimmed) return;

        state.sending = true;
        const sendBtn = el('chat-send');
        if (sendBtn) sendBtn.disabled = true;

        const local = {
            id: 'tmp-' + Date.now(),
            message: trimmed,
            isMine: true,
            pending: true,
            createdAt: new Date().toISOString(),
        };
        appendLocalMessage(local);

        const result = await api(`/api/requests/${requestId}/chat`, {
            method: 'POST',
            body: JSON.stringify({ message: trimmed }),
        });

        state.sending = false;
        if (sendBtn) sendBtn.disabled = false;

        if (!result.ok) {
            const index = state.chat.messages.findIndex((message) => message.id === local.id);
            if (index >= 0) {
                state.chat.messages[index] = { ...local, pending: false, failed: true };
                renderMessages(state.chat);
            }
            toast(result.data.error || 'ارسال پیام انجام نشد.', true);
            if (result.status === 403) {
                await loadChats({ silent: true });
                if (state.chats.some((chat) => chat.requestId === requestId)) {
                    await openChat(requestId, { silent: true });
                }
            }
            return;
        }

        const index = state.chat.messages.findIndex((message) => message.id === local.id);
        if (index >= 0) {
            state.chat.messages[index] = { ...result.data.message, isMine: true };
            renderMessages(state.chat);
        }
        state.signature = state.chat.messages.map((message) => message.id).join(',');

        const item = state.chats.find((chat) => chat.requestId === requestId);
        if (item) {
            item.lastMessage = trimmed;
            item.lastAt = result.data.message.createdAt || new Date().toISOString();
            item.lastSenderIsMe = true;
            renderList();
        }
    }

    /* ---------- پولینگ ---------- */
    function startChatPolling() {
        stopChatPolling();
        state.chatTimer = setInterval(() => {
            if (document.hidden || !state.activeId) return;
            openChat(state.activeId, { silent: true });
        }, POLL_CHAT_MS);
    }

    function stopChatPolling() {
        if (state.chatTimer) {
            clearInterval(state.chatTimer);
            state.chatTimer = null;
        }
    }

    /* =========================================================
       باشگاه عمومی — اتاق مشترک همهٔ کاربران
    ========================================================= */
    function paintLoungeCount() {
        const node = el('lounge-count');
        if (!node) return;
        node.textContent = state.loungeTotal
            ? `${toFa(state.loungeTotal)} پیام`
            : 'تازه شروع شده';
    }

    function loungeMessageNode(message) {
        const row = document.createElement('div');
        row.className = 'chat-msg ' + (message.isMine ? 'is-mine' : 'is-theirs');
        if (message.pending) row.classList.add('is-pending');
        if (message.failed) row.classList.add('is-failed');

        if (!message.isMine) {
            const who = document.createElement('span');
            who.className = 'chat-msg-who';
            who.textContent = message.userName || 'کاربر';
            row.appendChild(who);
        }

        const bubble = document.createElement('div');
        bubble.className = 'chat-msg-bubble';
        bubble.textContent = message.message;
        row.appendChild(bubble);

        const meta = document.createElement('div');
        meta.className = 'chat-msg-meta';

        const time = document.createElement('span');
        time.className = 'chat-msg-time';
        time.textContent = message.failed
            ? 'ارسال نشد'
            : faClock(message.createdAt) + (message.pending ? ' · در حال ارسال' : '');
        meta.appendChild(time);

        if (message.canDelete && !message.pending && !message.failed) {
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'chat-msg-del';
            del.textContent = 'حذف';
            del.setAttribute('aria-label', 'حذف این پیام');
            del.addEventListener('click', () => deleteLoungeMessage(message.id));
            meta.appendChild(del);
        }

        row.appendChild(meta);
        return row;
    }

    function renderLounge() {
        const body = el('lounge-body');
        if (!body) return;

        const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 140;
        body.textContent = '';

        if (!state.loungeMessages.length) {
            const empty = document.createElement('p');
            empty.className = 'lounge-empty';
            empty.textContent = 'هنوز کسی در باشگاه چیزی ننوشته. اولین سؤال یا معرفی را تو بنویس.';
            body.appendChild(empty);
        } else {
            let lastDay = '';
            state.loungeMessages.forEach((message) => {
                const day = faDayLabel(message.createdAt);
                if (day && day !== lastDay) {
                    const sep = document.createElement('span');
                    sep.className = 'chat-day';
                    sep.textContent = day;
                    body.appendChild(sep);
                    lastDay = day;
                }
                body.appendChild(loungeMessageNode(message));
            });
        }

        if (nearBottom || state.loungeMessages.some((message) => message.pending)) {
            body.scrollTop = body.scrollHeight;
        }
        paintLoungeCount();
    }

    async function loadLounge({ initial = false } = {}) {
        const after = initial ? 0 : state.loungeLastId;
        const result = await api('/api/community/messages' + (after ? `?after=${after}` : ''));

        if (result.status === 401) {
            showState('guest');
            return;
        }
        if (!result.ok) {
            if (initial) {
                const body = el('lounge-body');
                if (body) {
                    body.textContent = '';
                    const error = document.createElement('p');
                    error.className = 'lounge-empty';
                    error.textContent = result.data.error || 'دریافت باشگاه عمومی انجام نشد.';
                    body.appendChild(error);
                }
            }
            return;
        }

        const incoming = result.data.messages || [];
        state.loungeTotal = result.data.total || 0;

        if (initial) {
            state.loungeMessages = incoming;
        } else if (incoming.length) {
            const seen = new Set(state.loungeMessages.map((message) => message.id));
            incoming.forEach((message) => {
                if (!seen.has(message.id)) state.loungeMessages.push(message);
            });
        }

        if (result.data.lastId) state.loungeLastId = result.data.lastId;
        if (initial || incoming.length) renderLounge();
        else paintLoungeCount();

        state.loungeLoaded = true;
    }

    async function sendLoungeMessage(text) {
        const trimmed = text.trim().slice(0, MAX_LEN);
        if (!trimmed || state.loungeSending) return;

        state.loungeSending = true;
        const sendBtn = el('lounge-send');
        if (sendBtn) sendBtn.disabled = true;

        const local = {
            id: 'tmp-' + Date.now(),
            message: trimmed,
            isMine: true,
            pending: true,
            canDelete: false,
            userName: (state.me && state.me.name) || 'شما',
            createdAt: new Date().toISOString(),
        };
        state.loungeMessages.push(local);
        renderLounge();

        const result = await api('/api/community/messages', {
            method: 'POST',
            body: JSON.stringify({ message: trimmed }),
        });

        state.loungeSending = false;
        if (sendBtn) sendBtn.disabled = false;

        const index = state.loungeMessages.findIndex((message) => message.id === local.id);

        if (!result.ok) {
            if (index >= 0) {
                state.loungeMessages[index] = { ...local, pending: false, failed: true };
                renderLounge();
            }
            toast(result.data.error || 'ارسال پیام انجام نشد.', true);
            return;
        }

        if (index >= 0) state.loungeMessages[index] = result.data.message;
        state.loungeLastId = Math.max(state.loungeLastId, result.data.message.id);
        state.loungeTotal += 1;
        renderLounge();
    }

    async function deleteLoungeMessage(id) {
        if (!window.confirm('این پیام برای همه حذف شود؟')) return;

        const result = await api(`/api/community/messages/${id}`, { method: 'DELETE' });
        if (!result.ok) {
            toast(result.data.error || 'حذف پیام انجام نشد.', true);
            return;
        }

        state.loungeMessages = state.loungeMessages.filter((message) => message.id !== id);
        state.loungeTotal = Math.max(0, state.loungeTotal - 1);
        renderLounge();
        toast('پیام حذف شد.');
    }

    function startLounge() {
        if (!state.loungeLoaded) loadLounge({ initial: true });
        stopLoungePolling();
        state.loungeTimer = setInterval(() => {
            if (document.hidden || state.panel !== 'lounge') return;
            loadLounge();
        }, 5000);
    }

    function stopLoungePolling() {
        if (state.loungeTimer) {
            clearInterval(state.loungeTimer);
            state.loungeTimer = null;
        }
    }

    /* ---------- راه‌اندازی ---------- */
    function growTextarea(input) {
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 130) + 'px';
    }

    function bindComposer() {
        const form = el('chat-form');
        const input = el('chat-input');
        if (!form || !input) return;

        const autoGrow = () => growTextarea(input);

        input.addEventListener('input', () => {
            autoGrow();
            input.style.direction = 'auto';
        });

        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                form.requestSubmit();
            }
        });

        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const text = input.value;
            if (!text.trim()) return;
            input.value = '';
            autoGrow();
            sendMessage(text);
            input.focus();
        });
    }

    function bindLoungeComposer() {
        const form = el('lounge-form');
        const input = el('lounge-input');
        if (!form || !input) return;

        const autoGrow = () => growTextarea(input);

        input.addEventListener('input', () => {
            autoGrow();
            input.style.direction = 'auto';
        });

        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                form.requestSubmit();
            }
        });

        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const text = input.value;
            if (!text.trim()) return;
            input.value = '';
            autoGrow();
            sendLoungeMessage(text);
            input.focus();
        });
    }

    function bindBackButton() {
        const head = el('chat-head');
        if (!head || head.querySelector('.chat-back')) return;
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'chat-back';
        back.setAttribute('aria-label', 'بازگشت به فهرست گفت‌وگوها');
        back.innerHTML =
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
            '<path d="M15 5l-7 7 7 7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        back.addEventListener('click', closeChatWindow);
        head.insertBefore(back, head.firstChild);
    }

    function initNav() {
        document.querySelector('.menu-btn')?.addEventListener('click', () => {
            const menuButton = document.querySelector('.menu-btn');
            const navigation = document.querySelector('.nav-links');
            if (!navigation) return;
            const isOpen = navigation.classList.toggle('open');
            menuButton.setAttribute('aria-expanded', String(isOpen));
        });

        const revealEls = document.querySelectorAll('.reveal');
        if ('IntersectionObserver' in window) {
            const observer = new IntersectionObserver((entries) => {
                entries.forEach((entry) => {
                    if (entry.isIntersecting) {
                        entry.target.classList.add('visible');
                        observer.unobserve(entry.target);
                    }
                });
            }, { threshold: 0.15, rootMargin: '0px 0px -60px 0px' });
            revealEls.forEach((node) => observer.observe(node));
        } else {
            revealEls.forEach((node) => node.classList.add('visible'));
        }
    }

    async function start() {
        bindComposer();
        bindLoungeComposer();
        bindBackButton();
        initTabs();
        initNav();

        const me = await api('/api/me');
        if (!me.ok || !me.data.loggedIn) {
            showState('guest');
            return;
        }
        state.me = me.data;

        await loadChats();

        // ورود مستقیم به باشگاه عمومی با /community.html#lounge
        if (window.location.hash === '#lounge') {
            switchPanel('lounge');
        }

        const params = new URLSearchParams(window.location.search);
        const wanted = Number(params.get('request'));
        if (wanted && state.chats.some((chat) => chat.requestId === wanted)) {
            openChat(wanted);
        } else if (state.chats.length === 1 && state.panel !== 'lounge') {
            openChat(state.chats[0].requestId);
        }

        state.listTimer = setInterval(() => {
            if (document.hidden) return;
            loadChats({ silent: true });
        }, POLL_LIST_MS);

        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                loadChats({ silent: true });
                if (state.panel === 'lounge') loadLounge();
                else if (state.activeId) openChat(state.activeId, { silent: true });
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();
