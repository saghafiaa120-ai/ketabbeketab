import uuid

import mysql.connector
import requests

BASE = "http://127.0.0.1:5055"
ok = 0
fail = 0


def check(label, condition, extra=""):
    global ok, fail
    if condition:
        ok += 1
        print(f"PASS  {label}")
    else:
        fail += 1
        print(f"FAIL  {label} {extra}")


class CsrfSession(requests.Session):
    def request(self, method, url, **kwargs):
        if method.upper() not in {"GET", "HEAD", "OPTIONS", "TRACE"}:
            token_response = super().request("GET", f"{BASE}/api/csrf")
            token_response.raise_for_status()
            headers = dict(kwargs.pop("headers", {}) or {})
            headers["X-CSRF-Token"] = token_response.json()["token"]
            kwargs["headers"] = headers
        return super().request(method, url, **kwargs)


def register(name):
    s = CsrfSession()
    email = f"user{uuid.uuid4().hex[:8]}@test.local"
    r = s.post(f"{BASE}/api/register", json={"name": name, "email": email, "password": "password12345"})
    assert r.status_code == 200, r.text
    return s, r.json()["id"], email


# 1) مهمان
guest = CsrfSession()
r = guest.get(f"{BASE}/api/community/messages")
check("guest cannot read lounge", r.status_code == 401, r.status_code)
r = guest.post(f"{BASE}/api/community/messages", json={"message": "سلام"})
check("guest cannot post", r.status_code == 401, r.status_code)

a, a_id, a_email = register("مریم احمدی")
b, b_id, b_email = register("سعید رضایی")

# 2) ارسال پیام
r = a.post(f"{BASE}/api/community/messages", json={"message": "سلام به همه! کسی کتاب «کیمیاگر» را خوانده؟"})
check("post message", r.status_code == 200, r.text)
msg = r.json()["message"]
check("message payload has name", msg["userName"] == "مریم احمدی", msg.get("userName"))
check("own message isMine/canDelete", msg["isMine"] is True and msg["canDelete"] is True, msg)
first_id = msg["id"]

r = a.post(f"{BASE}/api/community/messages", json={"message": "   "})
check("empty message rejected", r.status_code == 400, r.text)
r = a.post(f"{BASE}/api/community/messages", json={"message": "x" * 1001})
check("too long rejected", r.status_code == 400, r.text)

# 3) فید اولیه
r = b.get(f"{BASE}/api/community/messages")
data = r.json()
check("feed returns messages", r.status_code == 200 and len(data["messages"]) >= 1, r.text)
first = [m for m in data["messages"] if m["id"] == first_id]
check("other user sees the message", len(first) == 1, data)
if first:
    check("isMine false for other", first[0]["isMine"] is False, first[0])
    check("canDelete false for other", first[0]["canDelete"] is False, first[0])
check("total counter", data["total"] >= 1, data.get("total"))

# 4) پیام دوم و فید افزایشی
r = b.post(f"{BASE}/api/community/messages", json={"message": "من خواندم، کتاب قشنگی است. سؤالی داری؟"})
check("second user posts", r.status_code == 200, r.text)
second_id = r.json()["message"]["id"]

r = a.get(f"{BASE}/api/community/messages?after={first_id}")
inc = r.json()["messages"]
check("incremental feed returns only newer", [m["id"] for m in inc] == [second_id], inc)
check("incremental lastId", r.json()["lastId"] == second_id, r.json().get("lastId"))

# 5) حذف
r = b.delete(f"{BASE}/api/community/messages/{first_id}")
check("cannot delete other's message", r.status_code == 403, r.text)
r = b.delete(f"{BASE}/api/community/messages/{second_id}")
check("author deletes own message", r.status_code == 200, r.text)
r = b.delete(f"{BASE}/api/community/messages/{second_id}")
check("deleted message is gone", r.status_code == 404, r.status_code)

# 6) مدیر
r = a.post(f"{BASE}/api/community/messages", json={"message": "پیام برای حذف توسط مدیر"})
target_id = r.json()["message"]["id"]

db = mysql.connector.connect(host="127.0.0.1", port=3306, user="root", password="", database="ketabbeketab", charset="utf8mb4")
cur = db.cursor()
cur.execute("UPDATE users SET is_admin=1 WHERE id=%s", (b_id,))
db.commit()

r = b.get(f"{BASE}/api/me")
check("admin flag refreshed", r.json().get("isAdmin") is True, r.text)
r = b.get(f"{BASE}/api/community/messages")
admin_view = [m for m in r.json()["messages"] if m["id"] == target_id]
check("admin canDelete on others", bool(admin_view) and admin_view[0]["canDelete"] is True, admin_view)
r = b.delete(f"{BASE}/api/community/messages/{target_id}")
check("admin deletes other's message", r.status_code == 200, r.text)

cur.execute("UPDATE users SET is_admin=0 WHERE id=%s", (b_id,))
cur.execute("DELETE FROM community_messages WHERE user_id IN (%s, %s)", (a_id, b_id))
db.commit()

# 7) صفحه
r = guest.get(f"{BASE}/community.html")
check("community page has lounge markup", r.status_code == 200 and 'id="panel-lounge"' in r.text, r.status_code)
r = guest.get(f"{BASE}/static/js/community.js")
check("community.js has lounge logic", "loadLounge" in r.text, r.status_code)

print(f"\n=== {ok} passed, {fail} failed ===")
