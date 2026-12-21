import secrets
import time
import unittest
from unittest.mock import patch

import httpx
import app
from access import COOKIE, Sessions
from markets import Market


class SignIn(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.password='รหัส-'+secrets.token_urlsafe(22)
        self.access=Sessions()
        self.enterContext(patch.object(app,'PASSWORD',self.password))
        self.enterContext(patch.object(app,'sessions',self.access))
        self.client=await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app.app),base_url='https://example.test'))

    async def login(self, password, remember=False):
        return await self.client.post('/api/login',json=dict(password=password,remember=remember),
                                      headers={'X-Pulse':'paper'})

    async def test_public_form_and_protected_portfolio(self):
        for path in ['/','/login','/index.html']:
            r=await self.client.get(path)
            self.assertEqual(r.status_code,200)
            self.assertNotIn('www-authenticate',r.headers)
            self.assertIn('type="password"',r.text)
            self.assertNotIn('username',r.text)
            self.assertNotIn(self.password,r.text)
        self.assertEqual((await self.client.head('/')).status_code,200)
        for path in ['/login.css','/login.js','/orbit.svg','/fonts/thai.woff2','/healthz']:
            self.assertEqual((await self.client.get(path)).status_code,200)
        for path in ['/api/session','/api/state','/api/guide','/api/news','/api/backtest','/api/backup']:
            r=await self.client.get(path)
            self.assertEqual(r.status_code,401)
            self.assertNotIn('www-authenticate',r.headers)
        self.assertEqual((await self.client.post('/api/action',headers={'X-Pulse':'paper'})).status_code,401)

    async def test_session_expiration_and_logout(self):
        r=await self.login(self.password)
        self.assertEqual(r.status_code,200)
        self.assertNotIn(self.password,r.text)
        self.assertNotIn('Max-Age',r.headers['set-cookie'])
        for key in ('Secure','HttpOnly','SameSite=lax'):
            self.assertIn(key,r.headers['set-cookie'])
        self.assertIn('กระดานเทรด',(await self.client.get('/')).text)
        first=self.client.cookies[COOKIE]
        r=await self.login(self.password,True)
        self.assertIn('Max-Age=604800',r.headers['set-cookie'])
        self.assertNotIn(first,self.access.tokens)
        self.access.tokens[self.client.cookies[COOKIE]]=0
        self.assertEqual((await self.client.get('/api/state')).status_code,401)
        await self.login(self.password)
        saved=self.client.cookies[COOKIE]
        r=await self.client.post('/api/logout',json={},headers={'X-Pulse':'paper'})
        self.assertEqual(r.status_code,200)
        self.assertNotIn(COOKIE,self.client.cookies)
        self.assertNotIn(saved,self.access.tokens)
        self.assertEqual((await self.client.get('/api/state')).status_code,401)

    async def test_validation_and_retry(self):
        for headers in [{},{'X-Pulse':'paper','Sec-Fetch-Site':'cross-site'}]:
            r=await self.client.post('/api/login',json={'password':self.password},headers=headers)
            self.assertEqual(r.status_code,403)
        r=await self.client.post('/api/login',json={'password':self.password,'remember':'yes'},
                                 headers={'X-Pulse':'paper'})
        self.assertEqual(r.status_code,400)
        self.assertNotIn(self.password,r.text)
        for n in range(6):
            r=await self.login('wrong')
            self.assertEqual(r.status_code,401)
            self.assertNotIn('www-authenticate',r.headers)
            self.assertNotIn(COOKIE,self.client.cookies)
        r=await self.login(self.password)
        self.assertEqual(r.status_code,429)
        self.assertIn('retry-after',r.headers)
        with patch('access.monotonic',return_value=time.monotonic()+65):
            self.assertEqual((await self.login(self.password)).status_code,200)

    async def test_public_feed_rate_limit_uses_fallback(self):
        requests=[]
        async def reply(req):
            requests.append(req.url.host)
            if req.url.host=='www.coindesk.com':
                return httpx.Response(429,headers={'Retry-After':'1200'})
            return httpx.Response(200,text=(
                '<rss><channel><item><title>Bitcoin rises</title><link>https://decrypt.co/story</link>'
                '<pubDate>Sun, 20 Dec 2026 11:00:00 GMT</pubDate></item></channel></rss>'))
        feed=Market()
        await feed.client.aclose()
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            feed.client=client
            await feed.headlines()
            self.assertGreater(feed.news_retry['CoinDesk'],time.time()+1190)
            self.assertEqual(feed.news[0]['source'],'Decrypt')
            await feed.headlines()
            self.assertEqual(requests,['www.coindesk.com','decrypt.co','decrypt.co'])
