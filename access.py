"""Single-owner browser sessions. Only opaque random IDs reach the browser."""
from collections import OrderedDict
from dataclasses import dataclass
import secrets
from time import monotonic

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr

COOKIE = 'pulse_session'
PUBLIC = frozenset(('/healthz','/api/login','/login.css','/login.js','/orbit.svg','/logo.svg',
                    '/fonts/thai.woff2','/fonts/inter.woff2'))
SIGN_IN = frozenset(('/studio','/studio.html','/','/index.html','/login','/login.html'))
SESSION_TTL = 12 * 3600
REMEMBER_TTL = 7 * 86400


class Credentials(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid', hide_input_in_errors=True)
    password: SecretStr = Field(min_length=1, max_length=1024)
    remember: bool = False


@dataclass
class Attempts:
    start: float
    count: int = 0


class Sessions:
    def __init__(self):
        self.tokens = {}
        self.failures = OrderedDict()

    def allows(self, request: Request):
        token = request.cookies.get(COOKIE, '')
        if self.tokens.get(token, 0) <= monotonic():
            self.tokens.pop(token,None)
            return False
        return True

    def revoke(self, request: Request):
        self.tokens.pop(request.cookies.get(COOKIE,''),None)

    def create(self, request: Request, form: Credentials, password: str, secure: bool):
        now = monotonic()
        client = request.client.host if request.client else 'unknown'
        attempts = self.failures.get(client)
        if attempts is None or now-attempts.start >= 60:
            attempts = Attempts(now)
        if attempts.count >= 6:
            wait = max(1,int(61-(now-attempts.start)))
            raise HTTPException(429,'กรอกรหัสไม่ถูกต้องหลายครั้ง โปรดรอสักครู่',
                                headers={'Retry-After':str(wait)})
        supplied = form.password.get_secret_value()
        if not password or not secrets.compare_digest(supplied.encode(), password.encode()):
            attempts.count += 1
            self.failures[client] = attempts
            self.failures.move_to_end(client)
            if len(self.failures)>512:
                self.failures.popitem(last=False)
            raise HTTPException(401,'รหัสผ่านไม่ถูกต้อง กรุณาลองอีกครั้ง')
        self.failures.pop(client,None)
        self.revoke(request)
        self.tokens = {k:v for k,v in self.tokens.items() if v>now}
        if len(self.tokens)>=32:
            self.tokens.pop(next(iter(self.tokens)))
        token = secrets.token_urlsafe(32)
        ttl = REMEMBER_TTL if form.remember else SESSION_TTL
        self.tokens[token] = now+ttl
        response = JSONResponse({'ok':True})
        response.set_cookie(COOKIE,token,max_age=ttl if form.remember else None,
                            httponly=True,secure=secure,samesite='lax',path='/')
        return response
