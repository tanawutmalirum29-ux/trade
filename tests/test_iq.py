from email.utils import formatdate
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

import httpx

import app
from iq import IQFeed, QUOTES, HISTORICAL, candles, read_quote
from markets import Market
from strategy import initial

NOW = 1800000000


def bitcoin(**changes):
    return dict(dict(id=1979, ticker='BTC', type='Crypto', isOTC=False,
                     name='Bitcoin-PerpFuture', quotation={'bid':100, 'ask':102}), **changes)


class PublicPrices(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.sent = []
        self.stamp = NOW
        self.headers = {}
        self.status = 200
        self.asset = bitcoin()
        self.clock = patch('iq.time.time', side_effect=lambda: self.stamp+.25)
        self.clock.start()
        self.addCleanup(self.clock.stop)
        self.client = httpx.AsyncClient(transport=httpx.MockTransport(self.endpoint))
        self.addAsyncCleanup(self.client.aclose)
        self.feed = IQFeed(self.client)
        self.feed.watch('perp','BTC',10)

    def endpoint(self, req):
        self.sent.append(req)
        self.assertNotIn('authorization', req.headers)
        self.assertNotIn('cookie', req.headers)
        if req.method == 'POST':
            self.assertEqual(str(req.url), QUOTES)
            self.assertNotIn(b'mutation', req.content)
            return httpx.Response(self.status, headers={'Date': formatdate(self.stamp, usegmt=True),
                                                         **self.headers},
                                  json={'data':{'q1979': self.asset}})
        self.assertEqual(str(req.url).split('?')[0], HISTORICAL)
        p = req.url.params
        self.assertEqual(p['active_id'], '1979')
        self.assertEqual(p['only_round'], 'true')
        start, end = int(p['from']), int(p['to'])
        self.assertLessEqual(end-start, 3600000)
        self.assertLess(end, (NOW-1800)*1000)
        return httpx.Response(200, json={'quotes':[
            {'ts':t, 'value':500+(t//1000)%17} for t in range(start, end+1, 1000)]})

    def snapshot(self, step=10, phase=0, rev=0):
        return self.feed.snapshot('perp','BTC',step,phase,'trend',rev,self.stamp)[2]

    async def test_one_shared_query_grouped_by_contract(self):
        self.feed.watch('perp','BTC',15)
        self.feed.watch('crypto','ETH',10)
        self.assertEqual(list(self.feed.jobs(NOW)), ['iq'])
        await self.feed.prices()
        self.assertEqual(len(self.sent), 1)
        self.assertIn(b'active(id:816)', self.sent[0].content)
        self.assertEqual(self.sent[0].content.count(b'active(id:1979)'), 1)
        self.assertEqual(self.feed.jobs(NOW+11), {})
        g = self.snapshot()
        self.assertEqual((g['bid'],g['ask'],g['instrument'],g['quoteAt']), (100,102,1979,NOW))
        self.assertFalse(g['ready'])
        self.assertEqual(g['current'][4],101)
        self.assertIsNone(self.snapshot(rev=g['revision'])['bars'])
        self.assertEqual(self.feed.snapshot('crypto','BTC',10,0,'trend',0,NOW), ({},{},None))

    async def test_products_and_prices_are_not_interchangeable(self):
        for wrong in [dict(isOTC=True), dict(type='Forex'), dict(id=816), dict(name='Bitcoin'),
                      dict(ticker='ETH'), dict(quotation={'bid':101,'ask':100}),
                      dict(quotation={'bid':1, 'ask':'NaN'}), dict(quotation={'bid':0,'ask':1})]:
            with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                read_quote(bitcoin(**wrong), 'perp','BTC',NOW)

    async def test_old_duplicate_cached_and_missing_time_fail_closed(self):
        await self.feed.prices()
        for headers in [{}, {'Date':formatdate(NOW-5)}, {'Date':formatdate(NOW+3)},
                        {'Date':''}, {'Age':'2'}]:
            self.headers=headers
            with self.assertRaises(ValueError):
                await self.feed.prices()
        self.assertEqual(self.snapshot()['ticks'],[(NOW,100,102)])
        self.stamp += 7
        self.headers={}
        await self.feed.prices()
        self.assertEqual(self.snapshot()['ticks'],[(NOW+7,100,102)])

    async def test_respect_provider_rate_limit(self):
        self.status=429
        self.headers={'Retry-After':'100'}
        with self.assertRaises(httpx.HTTPStatusError):
            await self.feed.prices()
        self.stamp+=70
        self.feed.watch('perp','BTC',10)
        self.assertEqual(self.feed.jobs(self.stamp),{})
        await self.feed.prices()
        self.assertEqual(len(self.sent),1)

    async def test_archive_failure_does_not_interrupt_current_prices(self):
        await self.feed.prices()
        with self.assertRaises(httpx.HTTPStatusError):
            self.feed.check_response(httpx.Response(403,request=httpx.Request('GET', HISTORICAL)),
                                     archive=True)
        self.assertEqual(list(self.feed.jobs(NOW+1)), ['iq'])
        self.stamp+=1
        await self.feed.prices()
        self.assertEqual(self.snapshot()['quoteAt'],self.stamp)

    async def test_time_alignment_and_ohlc_use_only_observed_midpoints(self):
        ticks = [(NOW,10,12),(NOW+2,18,20),(NOW+3,16,18),(NOW+4,13,15),(NOW+6,18,22)]
        self.assertEqual(candles(ticks,10,3),[[NOW-7,11,19,11,19,1],[NOW+3,17,20,14,20,1]])
        await self.feed.prices()
        self.feed.samples[1979].extend((NOW+i,98,102) for i in range(1,24))
        g=self.snapshot(10,3)
        self.assertEqual((g['collected'],g['asof'],g['endAt']),(2,NOW+23,NOW+33))

    async def test_delayed_archive_is_for_examples_only_and_live_bars_are_closed(self):
        await self.feed.prices()
        await self.feed.history(1979,60)
        self.assertEqual(len(self.sent),4)  # 1 current and 3 archive pages
        self.assertEqual(self.snapshot(60)['collected'],0)
        self.assertEqual(self.snapshot(60)['required'],21)
        self.feed.samples[1979].extend((NOW+i,100,102) for i in range(1,1260))
        self.assertFalse(self.snapshot(60)['ready'])
        self.stamp+=1260
        self.feed.watch("perp","BTC",60)
        self.asset=bitcoin(quotation={'bid':500,'ask':502})
        await self.feed.prices()
        g=self.snapshot(60)
        self.assertTrue(g['ready'] and g['archived'])
        self.assertEqual(g['count'],15)
        self.assertEqual(g['close'],101)
        self.assertEqual(g['fast'],101)
        self.assertEqual(g['current'][4],501)
        self.assertEqual(len(g['bars']),22)
        self.assertEqual(g['side'],'wait')
        self.assertEqual(g['ticks'][-1],(self.stamp,500,502))

    async def test_local_only_needs_55_bars_and_retains_full_vote_count(self):
        await self.feed.prices()
        self.feed.samples[1979].extend((NOW+i,100,102) for i in range(1,550))
        self.assertFalse(self.snapshot()['ready'])
        self.stamp+=550
        self.feed.watch("perp","BTC",10)
        await self.feed.prices()
        g=self.snapshot()
        self.assertTrue(g['ready'])
        self.assertFalse(g['archived'])
        self.assertEqual(g['count'],15)

    async def test_endpoint_never_mixes_spot_or_paper_data(self):
        market=Market()
        self.addAsyncCleanup(market.client.aclose)
        market.iq=self.feed
        market.quotes={'BTC':{'price': 56800}}
        account=initial()
        with patch.object(app, 'PASSWORD', ''), patch.object(app, 'market',market), patch.object(app,'account',account):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app.app),
                                         base_url='http://test') as client:
                for source,code in [('crypto&pair=BNB',400),('other',422)]:
                    self.assertEqual((await client.get('/api/guide?source='+source)).status_code,code)
                waiting=(await client.get('/api/guide?source=perp')).json()
                self.assertIsNone(waiting['guide'])
                self.assertEqual(waiting['quotes'],{})
                await self.feed.prices()
                data=(await client.get('/api/guide?source=perp')).json()
                self.assertEqual(data['quotes']['BTC']['price'],101)
                self.assertEqual(data['guide']['source'],'perp')
                self.assertNotIn('account',data)
                self.assertEqual(market.guide_wanted,{})
                self.assertEqual(account,initial())
