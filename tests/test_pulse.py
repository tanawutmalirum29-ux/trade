import math
import unittest
from unittest.mock import patch
from strategy import (FEE, SLIP, START, backtest, day, enter, features, initial,
                      settled, signal, tick)
from markets import parse_news

NOW = 1_800_000_000


class ModelTest(unittest.TestCase):
    @staticmethod
    def series():
        rows = []
        for i in range(720):
            o = 100+math.sin(i*.18)+math.cos(i*.43)
            c = 100+math.sin((i+1)*.18)+math.cos((i+1)*.43)
            rows.append([NOW+i*60,o,max(o,c)+.05,min(o,c)-.05,c,5+math.sin(i)])
        return rows

    def test_prediction_cannot_see_future_bars(self):
        bars = self.series()
        i = 492
        prediction = signal(features(bars),i)
        self.assertEqual(prediction,signal(features(bars[:i+1]),i))
        self.assertEqual(prediction['count'],25)
        self.assertIn(prediction['score'],range(101))

    def test_backtest_proceeds(self):
        r = backtest('BTC','1m',self.series(),initial()['config'])
        self.assertEqual(len(r['curve']),300)
        self.assertTrue(r['trades'])
        self.assertAlmostEqual(r['profit'],sum(t['pnl'] for t in r['trades']))
        self.assertAlmostEqual(r['profit'],r['curve'][-1],places=4)
        for t in r['trades']:
            self.assertGreaterEqual(t['opened'],r['start'])
            self.assertGreater(t['fees'],0)

    def test_stop_first_when_bar_hits_both_targets(self):
        rows = [[NOW+i*60,100,103,97,100,100] for i in range(720)]
        with patch('strategy.signal',return_value={'side':'buy'}):
            r = backtest('BTC','1m',rows,initial()['config'])
        self.assertTrue(r['trades'])
        self.assertEqual({t['reason'] for t in r['trades']},{'stop'})

    def test_news_filters_untrusted_links(self):
        item = '<item><title>Bitcoin rallies</title><pubDate>Sun, 20 Dec 2026 11:00:00 GMT</pubDate><link>{}</link></item>'
        d = '<rss><channel>'+item.format('https://www.coindesk.com/a')+item.format('https://other.invalid/a')+'</channel></rss>'
        news = parse_news(d)
        self.assertEqual(len(news),1)
        self.assertEqual(news[0]['coins'],['BTC'])
        self.assertGreater(news[0]['tone'],0)


class BotTest(unittest.TestCase):
    def setUp(self):
        self.a = initial()
        self.q = {'time':NOW,'bid':100,'ask':100.01}
        self.bot = dict(pair='BTC',frame='1m',evaluated=-1,started=NOW)

    def step(self,t=NOW,side='buy',bid=100,age=0):
        self.q.update(time=t-age,bid=bid,ask=bid+.01)
        tick(self.a,{'BTC':self.q},lambda *_:dict(side=side,score=70,asof=(t//60)*60),t)

    def test_disabled_default_and_only_one_position(self):
        self.step()
        self.assertIsNone(self.a['pos'])
        self.a['bot']=self.bot
        self.step()
        self.step(NOW+10)
        self.assertEqual(self.a['cash'],START-100)
        with self.assertRaises(ValueError):
            enter(self.a,'BTC','1m',self.q,NOW+10,'manual')

    def test_await_fresh_quotes(self):
        self.a['bot']=self.bot
        self.step(age=45)
        self.assertIsNone(self.a['pos'])
        self.step(age=1)  # quote predates current candle
        self.assertIsNone(self.a['pos'])
        self.step()
        self.step(NOW+45,bid=95,age=30)
        self.assertIsNotNone(self.a['pos'])
        self.step(NOW+46,bid=95)
        self.assertEqual(self.a['trades'][0]['reason'],'stop')

    def test_no_entry_on_wait_same_bar_and_no_immediate_reentry(self):
        self.a['bot']=self.bot
        self.step(side='wait')
        self.step(NOW+10)
        self.assertIsNone(self.a['pos'])
        self.step(NOW+60)
        self.step(NOW+64,bid=101)
        self.step(NOW+68)
        self.assertEqual(self.a['trades'][0]['reason'],'target')
        self.assertIsNone(self.a['pos'])

    def test_exits_after_disabled(self):
        self.a['bot']=self.bot
        self.step()
        self.a['bot']=None
        self.step(NOW+300)
        self.assertEqual(self.a['trades'][0]['reason'],'timeout')
        self.step(NOW+360)
        self.assertIsNone(self.a['pos'])

    def test_signal_exit(self):
        self.a['bot']=self.bot
        self.step()
        self.step(NOW+60,side='sell')
        self.assertEqual(self.a['trades'][0]['reason'],'signal')

    def test_daily_cap(self):
        self.a['config'].update(limit=5,amount=500)
        self.a['bot']=self.bot
        self.step()
        self.step(NOW+60,bid=98)
        self.assertIsNone(self.a['bot'])
        self.assertEqual(self.a['trades'][0]['reason'],'limit')
        with self.assertRaises(ValueError):
            enter(self.a,'BTC','1m',self.q,NOW+60,'manual')
        self.assertNotEqual(day(17*3600-1),day(17*3600))

    def test_fees_and_breakeven(self):
        enter(self.a,'BTC','1m',self.q,NOW,'manual')
        p = self.a['pos']
        r = settled(p,100,NOW,'manual')
        self.assertAlmostEqual(r['pnl'],100*(100*(1-SLIP)*(1-FEE)/(100.01*(1+SLIP)*(1+FEE))-1))
        self.assertAlmostEqual(settled(p,p['breakeven'],NOW,'manual')['pnl'],0)


if __name__=='__main__':
    unittest.main()
