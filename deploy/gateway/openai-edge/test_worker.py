"""Regression tests for the OpenAI edge Worker (worker.mjs).

The Worker is a plain `fetch(request, env)` module, so these tests load it
unmodified through `worker-harness.mjs` and drive it over loopback HTTP against a
mock LiteLLM origin. No Cloudflare account, network access or wrangler needed.

Run from the extension root:

    python3 -m unittest discover -s deploy/gateway/openai-edge -p 'test_*.py' -v

Covered behaviours:
  * the caller's LiteLLM key is forwarded unchanged, and the Access service token
    is injected (caller-supplied CF-* headers are dropped)
  * missing/invalid Authorization, unknown paths and unsupported methods answer
    JSON in the OpenAI error shape without touching the origin
  * an origin redirect becomes a 502 instead of leaking an unusable Location
  * an Access rejection page (HTML) becomes a JSON 502, while LiteLLM's own JSON
    errors pass through byte-for-byte
  * missing Access secrets answer 500 instead of proxying unauthenticated
  * an origin that never answers is cut off with a JSON 504, while a slow origin
    inside the budget still answers; the default and the deployed timeout both
    stay at 90 s or more, because a non-streaming completion sends no headers
    until it is done
  * unpublished paths answer 404 and an over-budget key answers 429, through the
    Cloudflare rate limiting binding when present and the per-isolate fallback
    otherwise
  * the local window rolls over into a fresh allowance and sweeps expired buckets
    once the map is above its prune threshold
  * LM Studio's native inventory is published, its key is checked against LiteLLM
    once first, and only id/type/state reach the client; a failed key check
    (Access HTML, unreachable origin) is a gateway fault, never a bad key, and a
    200 that is not JSON is a gateway fault too
"""

import http.client
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
HARNESS = os.path.join(HERE, 'worker-harness.mjs')
NODE = os.environ.get('NODE_BIN') or shutil.which('node')

ACCESS_ID = 'edge-id.access'
ACCESS_SECRET = 'edge-secret'

HTML_ACCESS_PAGE = (
    '<!DOCTYPE html><html><head><title>Error · Cloudflare Access</title></head>'
    '<body>denied</body></html>'
).encode()

# A 200 whose body is a page, not the inventory JSON.
HTML_NOT_INVENTORY = b'<html><body>proxy answered instead</body></html>'

LITELLM_401 = {
    'error': {
        'message': 'Authentication Error, Invalid API key provided.',
        'type': 'invalid_request_error',
        'param': None,
        'code': 401,
    }
}


class MockOrigin:
    """A stand-in for the Access-protected LiteLLM origin."""

    def __init__(self):
        self.requests = []
        origin = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, *args):
                pass

            def do_GET(self):
                self._handle()

            def do_POST(self):
                self._handle()

            def _handle(self):
                length = int(self.headers.get('Content-Length') or 0)
                body = self.rfile.read(length) if length else b''
                origin.requests.append({
                    'method': self.command,
                    'path': self.path,
                    'headers': {name.lower(): value for name, value in self.headers.items()},
                    'body': body,
                })
                origin.route(self)

        class QuietServer(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, request, client_address):
                # A client that closes an SSE stream early is expected here.
                pass

        self.server = QuietServer(('127.0.0.1', 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def start(self):
        self.thread.start()
        return self

    def stop(self):
        self.server.shutdown()
        self.server.server_close()

    def url(self):
        return 'http://127.0.0.1:%d' % self.port

    def route(self, handler):
        path, _, query = handler.path.partition('?')
        mode = parse_qs(query).get('mode', [''])[0]

        # The key verdicts the edge's own check is meant to see. Only the plain
        # path answers them, so every mode-based test below keeps its behaviour.
        if path == '/v1/models' and not mode:
            authorization = handler.headers.get('Authorization')
            if authorization == 'Bearer sk-bogus':
                self.reply(handler, 401, LITELLM_401)
                return

            if authorization == 'Bearer sk-access-fault':
                # Access turning the edge away before LiteLLM sees the key.
                self.reply(handler, 403, HTML_ACCESS_PAGE, 'text/html;charset=UTF-8')
                return

        if path == '/api/v0/models':
            if handler.headers.get('Authorization') == 'Bearer sk-html-inventory':
                self.reply(handler, 200, HTML_NOT_INVENTORY, 'text/html; charset=UTF-8')
                return

            self.reply(handler, 200, {
                'object': 'list',
                'data': [
                    {
                        'id': 'first-model', 'type': 'llm', 'state': 'not-loaded',
                        'publisher': 'qwen', 'arch': 'qwen3', 'compatibility_type': 'gguf',
                        'quantization': 'Q4_K_M', 'max_context_length': 32768,
                        'path': '/Users/someone/.lmstudio/models/qwen.gguf',
                    },
                    {
                        'id': 'loaded-model', 'type': 'llm', 'state': 'loaded',
                        'quantization': 'Q4_K_M',
                    },
                    {'id': 'embed-model', 'type': 'embeddings', 'state': 'loaded'},
                    {'id': 42},
                ],
                'echo': {
                    'authorization': handler.headers.get('Authorization'),
                    'cf_id': handler.headers.get('CF-Access-Client-Id'),
                    'cf_secret': handler.headers.get('CF-Access-Client-Secret'),
                },
            })
            return

        if path == '/v1/models' and not mode:
            self.reply(handler, 200, {
                'object': 'list',
                'data': [{'id': 'local-llm'}],
                'echo': {
                    'authorization': handler.headers.get('Authorization'),
                    'cf_id': handler.headers.get('CF-Access-Client-Id'),
                    'cf_secret': handler.headers.get('CF-Access-Client-Secret'),
                    'cf_connecting_ip': handler.headers.get('CF-Connecting-IP'),
                    'x_forwarded_for': handler.headers.get('X-Forwarded-For'),
                    'cookie': handler.headers.get('Cookie'),
                    'proxy_authorization': handler.headers.get('Proxy-Authorization'),
                },
            })
            return

        if path == '/v1/models' and mode == 'redirect':
            handler.send_response(302)
            handler.send_header('Location', 'https://llm.bkmcoding.com/v1/models')
            handler.send_header('Content-Length', '0')
            handler.end_headers()
            return

        if path == '/v1/models' and mode == 'html403':
            self.reply(handler, 403, HTML_ACCESS_PAGE, 'text/html;charset=UTF-8')
            return

        if path == '/v1/models' and mode == 'json401':
            self.reply(handler, 401, LITELLM_401)
            return

        if path == '/v1/chat/completions':
            frames = [
                b'data: {"object":"chat.completion.chunk","choices":[{"delta":{"content":"He"}}]}\n\n',
                b'data: {"object":"chat.completion.chunk","choices":[{"delta":{"content":"llo"}}]}\n\n',
                b'data: [DONE]\n\n',
            ]
            handler.send_response(200)
            handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
            handler.send_header('Connection', 'close')
            handler.end_headers()
            try:
                for frame in frames:
                    handler.wfile.write(frame)
                    handler.wfile.flush()
                    time.sleep(0.05)
            except (ConnectionResetError, BrokenPipeError):
                pass
            handler.close_connection = True
            return

        if path == '/v1/models' and mode == 'slow':
            # Answers, but only after a wait a connect-only timeout would kill.
            time.sleep(1.2)
            self.reply(handler, 200, {'object': 'list', 'data': [{'id': 'slow-llm'}]})
            return

        if path == '/v1/models' and mode == 'stall':
            # Never answers within the Worker's timeout.
            time.sleep(5)
            self.reply(handler, 200, {'object': 'list', 'data': []})
            return

        self.reply(handler, 404, {'detail': 'Not Found'})

    @staticmethod
    def reply(handler, status, payload, content_type='application/json'):
        body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        handler.send_response(status)
        handler.send_header('Content-Type', content_type)
        handler.send_header('Content-Length', str(len(body)))
        handler.end_headers()
        handler.wfile.write(body)


class WorkerHarness:
    """worker.mjs served over loopback by worker-harness.mjs."""

    def __init__(
        self,
        origin_url,
        with_access=True,
        timeout_ms=None,
        rate_max=None,
        rate_binding=None,
        rate_window_ms=None,
        seed_expired=None,
        expose_buckets=False,
    ):
        env = dict(os.environ, HARNESS_ORIGIN=origin_url)
        env.pop('HARNESS_ACCESS_ID', None)
        env.pop('HARNESS_ACCESS_SECRET', None)
        if with_access:
            env['HARNESS_ACCESS_ID'] = ACCESS_ID
            env['HARNESS_ACCESS_SECRET'] = ACCESS_SECRET
        if timeout_ms is not None:
            env['HARNESS_TIMEOUT'] = str(timeout_ms)
        if rate_max is not None:
            env['HARNESS_RATE_MAX'] = str(rate_max)
        if rate_binding is not None:
            env['HARNESS_RATE_BINDING'] = str(rate_binding)
        if rate_window_ms is not None:
            env['HARNESS_RATE_WINDOW'] = str(rate_window_ms)
        if seed_expired is not None:
            env['HARNESS_SEED_EXPIRED'] = str(seed_expired)
        if expose_buckets:
            env['HARNESS_EXPOSE_BUCKETS'] = '1'

        self.process = subprocess.Popen(
            [NODE, HARNESS],
            cwd=HERE,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        line = self.process.stdout.readline().strip()
        if not line.startswith('PORT='):
            self.stop()
            raise RuntimeError('harness failed to start: %r %s' % (line, self.process.stderr.read()))
        self.port = int(line.split('=', 1)[1])

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
        for stream in (self.process.stdout, self.process.stderr):
            if stream:
                stream.close()

    def request(self, method, path, headers=None, body=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=15)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            payload = response.read()
            return response.status, {name.lower(): value for name, value in response.getheaders()}, payload
        finally:
            connection.close()


@unittest.skipUnless(NODE, 'node is required to load worker.mjs')
class OpenAIEdgeWorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.origin = MockOrigin().start()
        cls.worker = WorkerHarness(cls.origin.url())

    @classmethod
    def tearDownClass(cls):
        cls.worker.stop()
        cls.origin.stop()

    def setUp(self):
        self.origin.requests.clear()

    def json_body(self, payload):
        try:
            return json.loads(payload.decode())
        except (UnicodeDecodeError, json.JSONDecodeError):
            self.fail('response was not JSON: %r' % payload[:200])

    def assert_error_shape(self, payload, code):
        body = self.json_body(payload)
        self.assertIn('error', body)
        self.assertIsInstance(body['error'].get('message'), str)
        self.assertIn(body['error'].get('type'), ('invalid_request_error', 'api_error'))
        self.assertEqual(body['error'].get('code'), code)
        return body

    # --- proxying -------------------------------------------------------

    def test_bearer_key_is_forwarded_unchanged_and_access_token_injected(self):
        status, _, payload = self.worker.request('GET', '/v1/models', {
            'Authorization': 'Bearer sk-user-123',
            'CF-Access-Client-Id': 'caller-supplied',
            'CF-Connecting-IP': '10.9.9.9',
            'X-Forwarded-For': '10.8.8.8',
            'Cookie': 'session=abc123',
            'Proxy-Authorization': 'Basic cHJveHk=',
        })

        self.assertEqual(status, 200)
        echo = self.json_body(payload)['echo']
        self.assertEqual(echo['authorization'], 'Bearer sk-user-123')
        self.assertEqual(echo['cf_id'], ACCESS_ID)
        self.assertEqual(echo['cf_secret'], ACCESS_SECRET)
        self.assertIsNone(echo['cf_connecting_ip'], 'caller CF-Connecting-IP must not reach the origin')
        self.assertIsNone(echo['x_forwarded_for'], 'caller X-Forwarded-For must not reach the origin')
        self.assertIsNone(echo['cookie'], 'caller Cookie must not reach the origin')
        self.assertIsNone(echo['proxy_authorization'], 'caller Proxy-Authorization must not reach the origin')

    def test_loaded_model_inventory_is_published_with_the_key_checked_first(self):
        status, headers, payload = self.worker.request('GET', '/api/v0/models', {
            'Authorization': 'Bearer sk-user-123',
        })

        self.assertEqual(status, 200)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertEqual(self.json_body(payload)['data'], [
            {'id': 'first-model', 'type': 'llm', 'state': 'not-loaded'},
            {'id': 'loaded-model', 'type': 'llm', 'state': 'loaded'},
            {'id': 'embed-model', 'type': 'embeddings', 'state': 'loaded'},
        ], 'the load state is the point; ids without one are not enough')
        # Nothing else about the host's files or hardware leaves the edge.
        self.assertNotIn(b'publisher', payload)
        self.assertNotIn(b'quantization', payload)
        self.assertNotIn(b'max_context_length', payload)
        self.assertNotIn(b'/Users/', payload)
        # LiteLLM validates the key once, then the inventory is read.
        self.assertEqual(
            [request['path'] for request in self.origin.requests],
            ['/v1/models', '/api/v0/models'],
        )
        check = self.origin.requests[0]['headers']
        self.assertEqual(check['authorization'], 'Bearer sk-user-123')
        self.assertEqual(check['cf-access-client-id'], ACCESS_ID)
        self.assertEqual(check['cf-access-client-secret'], ACCESS_SECRET)
        # The inventory request carries the same key and service token, so the
        # new path cannot quietly drop the Access header the origin needs.
        inventory = self.origin.requests[1]['headers']
        self.assertEqual(inventory['authorization'], 'Bearer sk-user-123')
        self.assertEqual(inventory['cf-access-client-id'], ACCESS_ID)
        self.assertEqual(inventory['cf-access-client-secret'], ACCESS_SECRET)

    def test_inventory_is_refused_when_litellm_rejects_the_key(self):
        status, headers, payload = self.worker.request('GET', '/api/v0/models', {
            'Authorization': 'Bearer sk-bogus',
        })

        self.assertEqual(status, 401)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assert_error_shape(payload, 'invalid_api_key')
        self.assertEqual(
            [request['path'] for request in self.origin.requests],
            ['/v1/models'],
            'the inventory must not be read for a refused key',
        )

    def test_inventory_reports_an_access_fault_as_a_gateway_fault(self):
        status, headers, payload = self.worker.request('GET', '/api/v0/models', {
            'Authorization': 'Bearer sk-access-fault',
        })

        self.assertEqual(status, 502)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertNotIn('www-authenticate', headers, 'an Access fault must not read as a credential challenge')
        body = self.assert_error_shape(payload, 'bad_gateway')
        self.assertNotIn('not accepted', body['error']['message'])
        self.assertNotIn(b'<!DOCTYPE html>', payload)
        self.assertEqual(
            [request['path'] for request in self.origin.requests],
            ['/v1/models'],
            'the inventory must not be read when the key could not be checked',
        )

    def test_inventory_reports_an_unreachable_origin_as_a_gateway_fault(self):
        # A port nothing listens on: the key check cannot reach the origin at
        # all, which is not the caller's key being wrong.
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            dead_port = probe.getsockname()[1]

        worker = WorkerHarness('http://127.0.0.1:%d' % dead_port)
        try:
            status, headers, payload = worker.request('GET', '/api/v0/models', {
                'Authorization': 'Bearer sk-user-123',
            })
        finally:
            worker.stop()

        self.assertEqual(status, 502)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertNotIn('www-authenticate', headers)
        body = self.assert_error_shape(payload, 'bad_gateway')
        self.assertNotIn('not accepted', body['error']['message'])

    def test_inventory_200_that_is_not_json_is_a_gateway_fault(self):
        status, headers, payload = self.worker.request('GET', '/api/v0/models', {
            'Authorization': 'Bearer sk-html-inventory',
        })

        self.assertEqual(status, 502)
        self.assertEqual(headers['content-type'], 'application/json')
        body = self.assert_error_shape(payload, 'gateway_error')
        self.assertIn('unexpected model list', body['error']['message'])
        self.assertNotIn(b'<html>', payload)
        # The key was fine, so both the check and the inventory were attempted.
        self.assertEqual(
            [request['path'] for request in self.origin.requests],
            ['/v1/models', '/api/v0/models'],
        )

    def test_inventory_takes_only_get(self):
        status, headers, payload = self.worker.request('POST', '/api/v0/models', {
            'Authorization': 'Bearer sk-user-123',
        })

        self.assertEqual(status, 405)
        self.assertEqual(headers.get('allow'), 'GET')
        self.assert_error_shape(payload, 'method_not_allowed')
        self.assertEqual(self.origin.requests, [])

    def test_sse_body_is_forwarded_with_its_content_type(self):
        status, headers, payload = self.worker.request('POST', '/v1/chat/completions', {
            'Authorization': 'Bearer sk-user-123',
            'Content-Type': 'application/json',
        }, body=b'{"stream":true}')

        self.assertEqual(status, 200)
        self.assertTrue(headers['content-type'].startswith('text/event-stream'))
        self.assertIn(b'"content":"He"', payload)
        self.assertIn(b'data: [DONE]', payload)

    # --- Worker-owned rejections ----------------------------------------

    def test_missing_authorization_is_json_401_and_origin_is_not_called(self):
        status, headers, payload = self.worker.request('GET', '/v1/models')

        self.assertEqual(status, 401)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertIn('www-authenticate', headers)
        self.assert_error_shape(payload, 'missing_api_key')
        self.assertEqual(self.origin.requests, [])

    def test_non_bearer_authorization_is_json_401(self):
        status, _, payload = self.worker.request('GET', '/v1/models', {'Authorization': 'Basic abc'})

        self.assertEqual(status, 401)
        self.assert_error_shape(payload, 'missing_api_key')
        self.assertEqual(self.origin.requests, [])

    def test_path_outside_v1_is_json_404(self):
        status, headers, payload = self.worker.request('GET', '/health', {'Authorization': 'Bearer sk-user-123'})

        self.assertEqual(status, 404)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assert_error_shape(payload, 'not_found')
        self.assertEqual(self.origin.requests, [])

    def test_unsupported_method_is_json_405_with_allow_header(self):
        status, headers, payload = self.worker.request('DELETE', '/v1/models', {'Authorization': 'Bearer sk-user-123'})

        self.assertEqual(status, 405)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertEqual(headers.get('allow'), 'GET')
        self.assert_error_shape(payload, 'method_not_allowed')
        self.assertEqual(self.origin.requests, [])

    def test_unpublished_path_is_json_404(self):
        status, _, payload = self.worker.request('POST', '/v1/key/generate', {'Authorization': 'Bearer sk-user-123'})

        self.assertEqual(status, 404)
        self.assert_error_shape(payload, 'not_found')
        self.assertEqual(self.origin.requests, [])

    def test_rate_limit_rejects_after_budget(self):
        worker = WorkerHarness(self.origin.url(), rate_max=3)
        try:
            results = [
                worker.request('GET', '/v1/models', {'Authorization': 'Bearer sk-user-123'})
                for _ in range(4)
            ]
        finally:
            worker.stop()

        self.assertEqual([result[0] for result in results[:3]], [200, 200, 200])
        status, headers, payload = results[3]
        self.assertEqual(status, 429)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertIn('retry-after', headers)
        self.assert_error_shape(payload, 'rate_limited')
        self.assertEqual(len(self.origin.requests), 3, 'a limited request must not reach the origin')

    def test_rate_limit_binding_refuses_over_its_own_limit(self):
        worker = WorkerHarness(self.origin.url(), rate_binding=3)
        try:
            results = [
                worker.request('GET', '/v1/models', {'Authorization': 'Bearer sk-user-123'})
                for _ in range(4)
            ]
        finally:
            worker.stop()

        self.assertEqual([result[0] for result in results[:3]], [200, 200, 200])
        status, headers, payload = results[3]
        self.assertEqual(status, 429)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertEqual(headers.get('retry-after'), '60')
        self.assert_error_shape(payload, 'rate_limited')

    def test_rate_limit_window_rollover_restores_the_allowance(self):
        worker = WorkerHarness(self.origin.url(), rate_max=1, rate_window_ms=300)
        try:
            exhausted = [
                worker.request('GET', '/v1/models', {'Authorization': 'Bearer sk-user-123'})[0]
                for _ in range(2)
            ]
            self.assertEqual(exhausted, [200, 429])
            time.sleep(0.45)
            after_rollover = worker.request(
                'GET', '/v1/models', {'Authorization': 'Bearer sk-user-123'}
            )[0]
        finally:
            worker.stop()

        self.assertEqual(after_rollover, 200, 'a new window must restore the allowance')

    def test_rate_limit_sweeps_expired_buckets_when_a_window_opens(self):
        worker = WorkerHarness(self.origin.url(), seed_expired=1030, expose_buckets=True)
        try:
            status, headers, _ = worker.request(
                'GET', '/v1/models', {'Authorization': 'Bearer sk-user-123'}
            )
        finally:
            worker.stop()

        self.assertEqual(status, 200)
        # 1,030 expired buckets plus this request's one: without the sweep the map
        # would still hold 1,031 entries.
        self.assertEqual(headers.get('x-test-rate-buckets'), '1')

    def test_rate_limit_local_window_still_caps_bursts_with_the_binding(self):
        # Binding effectively unlimited; the local window must still refuse.
        worker = WorkerHarness(self.origin.url(), rate_max=2, rate_binding=1000)
        try:
            results = [
                worker.request('GET', '/v1/models', {'Authorization': 'Bearer sk-user-123'})
                for _ in range(3)
            ]
        finally:
            worker.stop()

        self.assertEqual([result[0] for result in results[:2]], [200, 200])
        self.assertEqual(results[2][0], 429)
        self.assert_error_shape(results[2][2], 'rate_limited')

    # --- origin faults ---------------------------------------------------

    def test_origin_redirect_becomes_json_502(self):
        status, headers, payload = self.worker.request('GET', '/v1/models?mode=redirect', {'Authorization': 'Bearer sk-user-123'})

        self.assertEqual(status, 502)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertNotIn('location', headers)
        self.assert_error_shape(payload, 'bad_gateway')

    def test_stalled_origin_times_out_as_json_504(self):
        worker = WorkerHarness(self.origin.url(), timeout_ms=300)
        try:
            status, headers, payload = worker.request('GET', '/v1/models?mode=stall', {'Authorization': 'Bearer sk-user-123'})
        finally:
            worker.stop()

        self.assertEqual(status, 504)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assert_error_shape(payload, 'gateway_timeout')

    def test_slow_origin_within_the_budget_still_answers(self):
        worker = WorkerHarness(self.origin.url(), timeout_ms=8000)
        try:
            status, headers, payload = worker.request('GET', '/v1/models?mode=slow', {'Authorization': 'Bearer sk-user-123'})
        finally:
            worker.stop()

        self.assertEqual(status, 200, payload)
        self.assertIn(b'slow-llm', payload)

    def test_default_timeout_covers_a_non_streaming_completion(self):
        # A non-streaming completion sends no headers until generation ends, so the
        # default has to clear a whole answer: 30 s cut real asks off at the origin.
        source = (pathlib.Path(__file__).parent / 'worker.mjs').read_text()
        match = re.search(r'DEFAULT_ORIGIN_TIMEOUT_MS = ([\d_]+)', source)

        self.assertIsNotNone(match)
        self.assertGreaterEqual(int(match.group(1).replace('_', '')), 90_000)

    def test_deployed_timeout_var_does_not_undercut_the_default(self):
        # The var wins over the constant, so lowering it here would undo the fix
        # while the source test above still passed.
        config = (pathlib.Path(__file__).parent / 'wrangler.toml').read_text()
        match = re.search(r'^ORIGIN_TIMEOUT_MS = "(\d+)"', config, re.MULTILINE)

        self.assertIsNotNone(match, 'wrangler.toml must pin ORIGIN_TIMEOUT_MS')
        self.assertGreaterEqual(int(match.group(1)), 90_000)

    def test_access_html_error_becomes_json_502(self):
        status, headers, payload = self.worker.request('GET', '/v1/models?mode=html403', {'Authorization': 'Bearer sk-user-123'})

        self.assertEqual(status, 502)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertNotIn(b'<!DOCTYPE html>', payload)
        body = self.assert_error_shape(payload, 'gateway_error')
        self.assertIn('not your key', body['error']['message'])
        self.assertIn('upstream 403', body['error']['message'], 'upstream status must stay diagnosable')

    def test_litellm_json_error_passes_through_unchanged(self):
        status, headers, payload = self.worker.request('GET', '/v1/models?mode=json401', {'Authorization': 'Bearer sk-bogus'})

        self.assertEqual(status, 401)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertEqual(self.json_body(payload), LITELLM_401)

    # --- misconfiguration ------------------------------------------------

    def test_missing_access_secrets_is_json_500(self):
        worker = WorkerHarness(self.origin.url(), with_access=False)
        try:
            status, headers, payload = worker.request('GET', '/v1/models', {'Authorization': 'Bearer sk-user-123'})
        finally:
            worker.stop()

        self.assertEqual(status, 500)
        self.assertEqual(headers['content-type'], 'application/json')
        self.assert_error_shape(payload, 'edge_misconfigured')
        self.assertEqual(self.origin.requests, [])


if __name__ == '__main__':
    unittest.main()
