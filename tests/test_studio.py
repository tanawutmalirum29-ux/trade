import base64
import json
import time
import unittest
from unittest.mock import patch

import httpx

import app
import studio
from access import Sessions
from runpod_qr import code_for

URL = 'https://test01-8000.proxy.runpod.net/v1'
MODEL = dict(url=URL, model='example/vision', key='test-only-key')
NOW = 1800000001
IMAGE = base64.b64encode(b'\xff\xd8\xfftest\xff\xd9').decode()
PROFILE = '/api/studio/model'
ASK = '/api/studio/analyze'


class StudioTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.enterContext(patch.object(app,'PASSWORD','test-password'))
        self.enterContext(patch.object(app,'sessions',Sessions()))
        for attr,value in [('connections',{}),('invites',{}),('default',None)]:
            self.enterContext(patch.object(app.studio,attr,value))
        self.enterContext(patch('studio.time.time',return_value=NOW))
        self.enterContext(patch.object(app.market.iq,'clock_offset',0))
        self.snapshot=dict(bid=100,ask=100.02,quoteAt=NOW,step=10,asof=NOW-1,ready=True,
            current=[NOW-1,99,101,99,100.01],endAt=NOW+9,bars=[[NOW-11,99,101,99,100,1],[NOW-1,99,101,99,100.01,1]])
        self.enterContext(patch.object(app.market.iq,'snapshot',return_value=({}, {}, self.snapshot)))
        shared=dict(source='Example',seen=NOW-60,time=NOW-80,summary='RSS text',coins=[])
        news=[dict(shared,title='Recent'),dict(shared,title='Old',time=NOW-88000),
              dict(shared,title='Future',seen=NOW+2),dict(shared,title='Other',coins=['SOL'])]
        self.enterContext(patch.object(app.market,'news',news))
        self.enterContext(patch.object(app.market,'news_time',NOW-65))
        self.calls=[]
        self.verdict=dict(side='up',close='down',reason='reason',risk='risk',news='news',
            screen=dict(pair='BTC',product='perp',seconds=10,bid=100,ask=100.02,side='none'))
        async def chat(profile,messages,test=False):
            self.assertEqual(profile.key.get_secret_value(),MODEL['key'])
            if test:
                return True
            self.calls.append(messages)
            return studio.Verdict(**self.verdict)
        self.enterContext(patch.object(studio,'chat',chat))
        self.client=await self.browser()

    async def browser(self):
        return await self.enterAsyncContext(httpx.AsyncClient(transport=httpx.ASGITransport(app=app.app),
            base_url='https://test.invalid',headers={'X-Pulse':'paper'}))

    async def login(self,c):
        res=await c.post('/api/login',json={'password':'test-password'})
        self.assertEqual(res.status_code,200)

    async def configure(self):
        await self.login(self.client)
        response=await self.client.post(PROFILE,json=MODEL)
        self.assertEqual(response.status_code,200)
        self.assertNotIn(MODEL['key'],response.text)
        self.assertNotIn(URL,response.text)
        return dict(connection=response.json()['connection'],asof=NOW-1,pair='BTC',
                    frame='10s',source='perp',mode='quick')

    async def test_protected_endpoints_and_logout(self):
        form=await self.client.get('/studio')
        self.assertIn('id="password"',form.text)
        for path in (PROFILE,ASK,'/api/studio/wut'):
            self.assertEqual((await self.client.post(path,json={})).status_code,401)
        await self.configure()
        self.assertIn('id="phone"',(await self.client.get('/studio')).text)
        response=await self.client.post(PROFILE,json={'op':'invite'},headers={'sec-fetch-site':'cross-site'})
        self.assertEqual(response.status_code,403)
        await self.client.post('/api/logout')
        self.assertFalse(app.studio.connections)
        self.assertEqual((await self.client.get(PROFILE)).status_code,401)

    async def test_one_use_invite_never_contains_key(self):
        await self.configure()
        res=await self.client.post(PROFILE,json={'op':'invite'})
        self.assertEqual(res.json()['ttl'],120)
        self.assertNotIn(MODEL['key'],res.text)
        self.assertNotIn(URL,res.text)
        pair=dict(op='pair',code=res.json()['code'])
        c=await self.browser()
        self.assertEqual((await c.post(PROFILE,json=pair)).status_code,401)
        await self.login(c)
        joined=await c.post(PROFILE,json=pair)
        self.assertEqual(joined.json()['model'],MODEL['model'])
        self.assertNotIn(MODEL['key'],joined.text)
        self.assertEqual((await c.post(PROFILE,json=pair)).status_code,410)
        invitation=(await self.client.post(PROFILE,json={'op':'invite'})).json()
        nonce=invitation['code'][9:]
        sid,_=app.studio.invites[nonce]
        app.studio.invites[nonce]=(sid,time.monotonic()-1)
        self.assertEqual((await c.post(PROFILE,json=dict(op='pair',code=invitation['code']))).status_code,410)
        self.assertFalse((await c.post(PROFILE,json={'op':'disconnect'})).json()['connected'])

    async def test_only_runpod_https_urls_accepted_and_qr_excludes_secrets(self):
        await self.login(self.client)
        for url in ['http://localhost','https://example.invalid','https://127.0.0.1',URL+'?key=123',
                    URL+'/../','https://api.runpod.ai@invalid.example/v2/pod/openai/v1']:
            r=await self.client.post(PROFILE,json=dict(MODEL,url=url))
            self.assertEqual(r.status_code,400)
            self.assertNotIn(MODEL['key'],r.text)
            with self.assertRaises(ValueError):
                code_for(url,MODEL['model'])
        for url in [URL,'https://api.runpod.ai/v2/endpoint/openai/v1']:
            self.assertEqual(studio.endpoint(url+'/chat/completions'),url)
            payload=code_for(url,MODEL['model']).split('.')[1]
            self.assertEqual(json.loads(base64.urlsafe_b64decode(payload+'==')),dict(url=url,model=MODEL['model']))

    async def test_wut_route_size_and_media_type(self):
        await self.login(self.client)
        url='/api/studio/wut'
        self.assertEqual((await self.client.post(url,json={})).status_code,415)
        h={'content-type':studio.BINARY,'X-Wut-Route':'https://example.invalid'}
        self.assertEqual((await self.client.post(url,content=b'z'*128,headers=h)).status_code,400)
        self.assertEqual((await self.client.post(url,content=b'z'*131073,headers=h)).status_code,413)
        self.assertEqual((await self.client.post(url,content=b'z',headers=dict(h,**{'X-Wut-Route':'a'*64}))).status_code,400)

    async def test_only_closed_bars_filtered_news_numeric_history_and_no_image_by_default(self):
        data=await self.configure()
        data['history']=[dict(strategy='ai',up=2,net=1,n=2,text='untrusted',wins='not a number')]
        for _ in range(2):
            result=await self.client.post(ASK,json=data)
            self.assertEqual(result.status_code,200)
            self.assertEqual(result.json()['side'],'up')
            self.assertIsNone(result.json()['screen'])
        self.assertEqual(len(self.calls),1)
        payload=json.loads(self.calls[0][1]['content'])
        self.assertEqual(payload['candles'],[[NOW-11,99,101,99,100]])
        self.assertEqual([n['title'] for n in payload['news']],['Recent'])
        self.assertEqual(payload['news'][0]['summary'],'RSS text')
        self.assertEqual(payload['previousPaperResults'],[dict(strategy='ai',up=2,net=1,n=2)])
        self.assertNotIn(MODEL['key'],str(self.calls))

    async def test_vision_rejects_wrong_instrument_and_price(self):
        data=await self.configure()
        data['image']=IMAGE
        self.verdict['screen']['product']='crypto'
        r=await self.client.post(ASK,json=data)
        self.assertEqual(r.status_code,200)
        self.assertFalse(r.json()['matched'])
        self.assertEqual((r.json()['side'],r.json()['close']),('wait','none'))
        self.assertTrue(self.calls[0][1]['content'][1]['image_url']['url'].endswith(IMAGE))
        q=studio.Analysis(**data)
        for diff in [{'ask':111},{'pair':'ETH'},{'bid':None},{'seconds':15}]:
            obs=dict(self.verdict['screen'],product='perp',**diff)
            self.assertFalse(studio.check_screen(obs,q,self.snapshot)[1])
        self.assertTrue(studio.check_screen(dict(self.verdict['screen'],product='perp'),q,self.snapshot)[1])
        repeat=await self.client.post(ASK,json=dict(data,image=base64.b64encode(b'\xff\xd8\xffother\xff\xd9').decode()))
        self.assertEqual(repeat.status_code,429)

    async def test_stale_price_or_changed_model_never_receives_screen(self):
        data=await self.configure()
        data['image']=IMAGE
        for extra in [dict(connection='previous'),dict(asof=NOW-11)]:
            self.assertEqual((await self.client.post(ASK,json=dict(data,**extra))).status_code,409)
        self.assertEqual((await self.client.post(ASK,json=dict(data,image='bad'))).status_code,400)
        self.snapshot['quoteAt']=NOW-6
        self.assertEqual((await self.client.post(ASK,json=data)).status_code,409)
        self.assertFalse(self.calls)

    async def test_unready_or_late_model_can_only_wait(self):
        data=await self.configure()
        self.snapshot['ready']=False
        result=(await self.client.post(ASK,json=data)).json()
        self.assertEqual((result['side'],result['close']),('wait','none'))
        self.snapshot['ready']=True
        self.snapshot['endAt']=NOW+2
        conn=next(iter(app.studio.connections.values()))
        conn.recent.clear()
        conn.next_call=0
        with patch.object(studio,'time',wraps=time) as clock:
            clock.time.side_effect=[NOW,NOW,NOW+3]
            clock.monotonic.side_effect=time.monotonic
            result=(await self.client.post(ASK,json=data)).json()
        self.assertEqual((result['side'],result['close']),('wait','none'))


class Transports(unittest.IsolatedAsyncioTestCase):
    async def test_runpod_chat_and_untrusted_output(self):
        responses=[
            'OK',
            json.dumps(dict(side='down', close='up', reason='example', risk='risk', news='news')),
            'buy now', MODEL['key']
        ]
        def upstream(r):
            self.assertEqual(str(r.url), URL+'/chat/completions')
            self.assertEqual(r.headers['authorization'],'Bearer '+MODEL['key'])
            self.assertNotIn('cookie',r.headers)
            self.assertNotIn(MODEL['key'],r.content.decode())
            body=json.loads(r.content)
            self.assertFalse(body['stream'])
            self.assertEqual(body['model'],MODEL['model'])
            return httpx.Response(200,json={'choices':[{'message':{'content':responses.pop(0)}}]})
        profile=studio.Profile(**MODEL).checked()
        client=httpx.AsyncClient
        with patch.object(studio.httpx,'AsyncClient',side_effect=lambda **kw:client(
                transport=httpx.MockTransport(upstream),**kw)):
            self.assertTrue(await studio.chat(profile,[],test=True))
            self.assertEqual((await studio.chat(profile,[])).side,'down')
            for _ in range(2):
                with self.assertRaises(studio.HTTPException) as ctx:
                    await studio.chat(profile,[])
                self.assertEqual(ctx.exception.status_code,502)
                self.assertNotIn(MODEL['key'],str(ctx.exception.detail))

    async def test_wut_pinned_relay_validates_declared_length(self):
        route='c'*64
        packet=b'p'*128
        data=b'a'*32
        replies=[len(data),len(data)+1]
        def upstream(r):
            self.assertEqual(str(r.url),studio.RELAY+'/route/'+route)
            self.assertEqual(r.content,packet)
            self.assertNotIn('cookie',r.headers)
            self.assertNotIn('authorization',r.headers)
            return httpx.Response(200,content=data,headers={'X-Wut-Length':str(replies.pop(0))})
        client=httpx.AsyncClient
        with patch.object(studio.httpx,'AsyncClient',side_effect=lambda **kw:client(
                transport=httpx.MockTransport(upstream),**kw)):
            self.assertEqual((await studio.forward(packet,route)).body,data)
            with self.assertRaises(studio.HTTPException) as ctx:
                await studio.forward(packet,route)
            self.assertEqual(ctx.exception.status_code,502)
