import random
import time
import unittest
from unittest.mock import patch

import httpx

import app
from guide import HISTORY, aggregate, direction, guide_snapshot, valid_seconds
from markets import Market
from strategy import initial

NOW = 1_800_000_000


def seconds(n=1300, end=NOW):
    return [[t, 100, 101, 99, 100, 1] for t in range(end-n+1, end+1)]


class CandleTests(unittest.TestCase):
    def test_phase_aligns_chart_and_window(self):
        rows = seconds(end=NOW+6)
        rows[-4:] = [[NOW+3, 100, 100, 100, 100, 0], [NOW+4, 110, 121, 105, 120, 4],
                     [NOW+5, 120, 150, 116, 131, 7], [NOW+6, 131, 132, 115, 116, 2]]
        g = guide_snapshot(rows, 10, 3, 'quick', 0)
        self.assertEqual(len(g['bars']), HISTORY+1)
        self.assertEqual(g['current'], [NOW+3, 110, 150, 105, 116, 13])
        self.assertEqual((g['asof'], g['entryUntil'], g['endAt']), (NOW+3, NOW+8, NOW+13))
        self.assertEqual(g['quoteAt'], NOW+6)
        self.assertIsNone(guide_snapshot(rows, 10, 3, 'quick', NOW+3)['bars'])
        self.assertEqual(aggregate(rows, 60, 0), [])

    def test_open_bar_cannot_change_prediction(self):
        rows = seconds(end=NOW+4)
        before = guide_snapshot(rows, 10, 0, 'trend', 0)
        rows[-1] = [NOW+4, 100, 400, 10, 380, 999999]
        after = guide_snapshot(rows, 10, 0, 'trend', 0)
        for k in ['side', 'up', 'down', 'trend', 'momentum', 'candle', 'rsi', 'close']:
            self.assertEqual(before[k], after[k])
        self.assertNotEqual(before['current'], after['current'])
        self.assertEqual(before['side'], 'wait')
        self.assertEqual((before['up'], before['down']), (0, 0))

    def test_classification_is_symmetric_and_modes_have_distinct_horizons(self):
        rng = random.Random(4)
        bars, price = [], 100
        for t in range(HISTORY):
            close = price+rng.uniform(-1, 1)
            bars.append([t, price, max(close, price), min(close, price), close, 10+rng.uniform(-1, 1)])
            price = close
        mirrored = [[t, 200-o, 200-low, 200-high, 200-c, v] for t, o, high, low, c, v in bars]
        for mode, horizon in [('trend', 5), ('quick', 1)]:
            up, down = direction(bars, mode), direction(mirrored, mode)
            self.assertEqual((up['side'], down['side']), ('up', 'down'))
            self.assertEqual(up['horizon'], horizon)
            self.assertEqual(up['up'], down['down'])
            self.assertGreater(up['up'], up['count']/2)
        bars[-2][2] = 150  # no breakout
        self.assertEqual(direction(bars, 'quick')['side'], 'wait')

    def test_no_fake_prices_for_empty_seconds(self):
        rows = seconds(end=NOW+3)
        for row in rows[-15:]:
            row[5] = 0
        self.assertTrue(valid_seconds(rows))
        g = guide_snapshot(rows, 10, 0, 'quick', 0)
        self.assertIsNone(g['quoteAt'])
        self.assertEqual(g['recent'], [])
        self.assertFalse(valid_seconds(rows[:2]+rows[3:]))
        rows[1][2] = float('inf')
        self.assertFalse(valid_seconds(rows))


class GuideFeedTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.feed = Market()
        self.addAsyncCleanup(self.feed.client.aclose)

    async def test_bootstrap_pagination_and_current_second_replacement(self):
        calls, end = [], int(time.time())

        async def klines(route, params):
            self.assertEqual((route, params['interval'], params['symbol']), ('klines', '1s', 'BTCUSDT'))
            calls.append(params)
            until = params['endTime']//1000 if 'endTime' in params else end
            return [[t*1000, 100, 101, 99, 100, 1] for t in range(until-params['limit']+1, until+1)]

        self.feed.query = klines
        self.feed.watch_guide('BTC', 60)
        await self.feed.second_history('BTC')
        self.assertEqual(len(calls), 8)
        old = self.feed.seconds['BTC']
        old[-1][4] = 99
        await self.feed.second_history('BTC')
        self.assertEqual(len(calls), 9)
        self.assertEqual(calls[-1]['limit'], 8)
        self.assertEqual(self.feed.seconds['BTC'][-1][4], 100)
        self.assertEqual(len(aggregate(self.feed.seconds['BTC'], 60, 17)), HISTORY+1)
        old = self.feed.seconds['BTC']

        async def gap(*args):
            rows = await klines(*args)
            return rows[:3]+rows[4:]

        self.feed.query = gap
        with self.assertRaises(ValueError):
            await self.feed.second_history('BTC')
        self.assertIs(old, self.feed.seconds['BTC'])

    async def test_read_only_and_validated(self):
        self.feed.seconds['BTC'] = seconds()
        a = initial()
        with patch.object(app, 'PASSWORD', ''), patch.object(app, 'account', a), patch.object(app, 'market', self.feed):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app.app),
                                         base_url='http://test') as client:
                for bad in ['pair=GOLD','frame=7s','phase=10','phase=-1','mode=buy']:
                    response = await client.get('/api/guide?'+bad)
                    self.assertIn(response.status_code, [400, 422])
                response = await client.get('/api/guide?pair=BTC&mode=quick&frame=10s')
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()['guide']['horizon'], 1)
                self.assertNotIn('account', response.json())
                self.assertEqual(a, initial())
                self.assertEqual((await client.get('/api/state?frame=10s')).status_code, 400)
                self.assertEqual(self.feed.wanted, {})
