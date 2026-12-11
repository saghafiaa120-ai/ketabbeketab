"""CSRF integration checks; no running database is required."""
import os
import unittest
from unittest.mock import patch

# Importing the application must never connect to or modify a developer database.
with patch.dict(os.environ, {"DATABASE_URL": "mysql://test:test@127.0.0.1:1/test",
                             "DB_STARTUP_ATTEMPTS": "1", "SEED_DEMO_BOOKS": "0",
                             "ENSURE_ADMIN": "0", "SECRET_KEY": "test-only"}):
    import app as application

app = application.app
app.config.update(TESTING=True)


class CsrfTests(unittest.TestCase):
    def setUp(self):
        limiter = patch.object(application, "rate_limited", return_value=False)
        limiter.start()
        self.addCleanup(limiter.stop)
        self.client = app.test_client()

    def token(self, client=None):
        client = client or self.client
        response = client.get('/api/csrf')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        return response.json['token']

    def test_unsafe_endpoints_require_token(self):
        for method, path in [('POST', '/api/login'), ('POST', '/api/contact'),
                             ('POST', '/api/logout'), ('POST', '/api/books'),
                             ('DELETE', '/api/books/1'), ('POST', '/api/admin/users/1')]:
            with self.subTest(path=path):
                self.assertEqual(self.client.open(path, method=method).status_code, 403)

    def test_valid_token_reaches_view_and_is_bound_to_session(self):
        token = self.token()
        self.assertEqual(self.client.post('/api/contact', json={}, headers={'X-CSRF-Token': token}).status_code, 400)
        other = app.test_client()
        self.token(other)
        self.assertEqual(other.post('/api/contact', json={}, headers={'X-CSRF-Token': token}).status_code, 403)
        self.assertEqual(self.client.post('/api/contact', json={}, headers={'X-CSRF-Token': 'x' * 64}).status_code, 403)

    def test_logout_invalidates_token(self):
        old = self.token()
        self.assertEqual(self.client.post('/api/logout', headers={'X-CSRF-Token': old}).status_code, 200)
        self.assertEqual(self.client.post('/api/contact', headers={'X-CSRF-Token': old}).status_code, 403)
        self.assertNotEqual(old, self.token())

    def test_html_loads_csrf_before_page_scripts(self):
        for path in ['/', '/login.html', '/register.html', '/contact.html', '/books/book1.html']:
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 200)
                html = response.get_data(as_text=True)
                self.assertIn('/static/js/csrf.js', html)
                self.assertLess(html.index('/static/js/csrf.js'), html.index('</head>'))


if __name__ == '__main__':
    unittest.main()
