"""Versioned, private paper portfolio snapshots for a single user."""
from math import isclose, fsum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from strategy import FEE, FRAMES, PAIRS, START, initial

Timestamp = Annotated[float, Field(gt=0, lt=4102444800)]
Price = Annotated[float, Field(gt=0, lt=1e12)]


class Record(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False, strict=True)


class Settings(Record):
    amount: float = Field(ge=10, le=2500)
    tp: float = Field(ge=.3, le=10)
    sl: float = Field(ge=.1, le=10)
    limit: float = Field(ge=5, le=1000)


class Position(Record):
    pair: str
    frame: str
    source: Literal['bot','manual']
    opened: Timestamp
    expires: Timestamp | None
    qty: Price
    entry: Price
    cost: float = Field(ge=10, le=2500)
    breakeven: Price
    tp: Price
    sl: Price

    @model_validator(mode='after')
    def check_market(self):
        if self.pair not in PAIRS or self.frame not in FRAMES:
            raise ValueError('Unknown market')
        if self.source=='bot' and self.expires is None:
            raise ValueError('Missing expiry')
        if not self.sl < self.entry < self.tp or not isclose(self.qty*self.entry*(1+FEE),self.cost):
            raise ValueError('Invalid position')
        return self


class Trade(Position):
    closed: Timestamp
    exit: Price
    fees: float = Field(ge=0)
    pnl: float
    reason: Literal['target','stop','limit','manual','signal','timeout']

    @model_validator(mode='after')
    def check_result(self):
        if self.closed < self.opened or not isclose(
                self.qty*self.exit*(1-FEE)-self.cost, self.pnl, abs_tol=1e-7):
            raise ValueError('Invalid trade')
        return self


class Log(Record):
    time: Timestamp
    text: str = Field(max_length=512)


class Snapshot(Record):
    version: Literal['PulseTrade-1']
    saved: Timestamp
    cash: float = Field(ge=0, lt=1e12)
    config: Settings
    trades: list[Trade]
    pos: Position | None
    logs: list[Log] = Field(max_length=150)

    @model_validator(mode='after')
    def check_balance(self):
        expected = START + fsum(t.pnl for t in self.trades) - (self.pos.cost if self.pos else 0)
        if not isclose(self.cash, expected, abs_tol=1e-6):
            raise ValueError('Inconsistent balance')
        latest = self.pos.opened if self.pos else self.saved
        for trade in self.trades:
            if trade.closed > latest:
                raise ValueError('Overlapping trades')
            latest = trade.opened
        return self

    def portfolio(self):
        # A historical snapshot must never arm the bot.
        a = initial()
        a.update(self.model_dump(exclude={'version', 'saved'}))
        if self.trades:
            a['lastExit'] = self.trades[0].closed
        return a


def snapshot(account, now):
    return dict(version='PulseTrade-1', saved=now,
                **{k: account[k] for k in ('cash','config','trades','pos','logs')})
