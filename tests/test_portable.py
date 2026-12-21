import time
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import json
import httpx

import app
from portable import Snapshot, snapshot
from strategy import initial, close, enter


def sample():
    a = initial()
    now = time.time()
    a['config']['amount'] = 145.
    enter(a,'BTC','5m',dict(ask=99.8,bid=99.7,time=now-60),now-60,'manual')
    close(a,100,now-40,'manual')
    enter(a,'ETH','1m',dict(ask=1500,bid=1499.5,time=now-1),now-1,'bot')
    a['bot'] = {'pair':'ETH','frame':'1m','evaluated':-1,'started':now-1}
    return a


class Portability(unittest.IsolatedAsyncioTestCase):
    def test_snapshot(self):
        a = sample()
        data = snapshot(a,time.time())
        restored = Snapshot.model_validate_json(json.dumps(data)).portfolio()
        self.assertIsNone(restored['bot'])
        for key in ('trades','cash','config','logs','pos','lastExit'):
            self.assertEqual(restored[key],a[key])
        data['cash'] += 1
        with self.assertRaises(ValueError):
            Snapshot.model_validate(data)

    async def test_login_and_recovery(self):
        password = 'test-for-local-use-only'
        temp = tempfile.TemporaryDirectory(dir=app.ROOT)
        self.addCleanup(temp.cleanup)
        f = Path(temp.name)/'paper.json'
        local = sample()
        with patch.object(app,'PASSWORD',password), patch.object(app,'sessions',app.Sessions()), patch.object(app,'account',local), patch.object(app,'FILE',f):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app.app),base_url='http://test') as client:
                self.assertEqual((await client.get('/healthz')).status_code,200)
                for route in ['/api/backup','/api/state']:
                    self.assertEqual((await client.get(route)).status_code,401)
                self.assertEqual((await client.post('/api/login',json={'password':password},
                                                   headers={'X-Pulse':'paper'})).status_code,200)
                r = await client.get('/api/backup')
                self.assertEqual(r.status_code,200)
                self.assertIn('attachment',r.headers['content-disposition'])
                self.assertNotIn(password,r.text)
                data = r.json()
                async def restore():
                    return await client.post('/api/restore',json=data,headers={'X-Pulse':'paper'})
                self.assertEqual((await restore()).status_code,409)
                local.update(initial())
                self.assertEqual((await client.post('/api/restore',json=data)).status_code,403)
                data['pos']['pair'] = 'INVALID'
                self.assertEqual((await restore()).status_code,422)
                self.assertFalse(f.exists())
                data['pos']['pair'] = 'ETH'
                self.assertEqual((await restore()).status_code,200)
                self.assertIsNone(local['bot'])
                self.assertEqual(local['pos']['pair'],'ETH')
                self.assertEqual(json.loads(f.read_text()),local)
                self.assertEqual((await restore()).status_code,409)
