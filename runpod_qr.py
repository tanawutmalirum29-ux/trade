"""Display Pod location + model in a QR code for PulseTrade. Never reads API keys."""
import argparse
import base64
import json
import os
import re


def code_for(url, model):
    if not re.fullmatch(r'https://(?:[a-z0-9]{4,64}-[1-9]\d{0,4}\.proxy\.runpod\.net(?:/v1)?|'
                        r'api\.runpod\.ai/v2/[a-zA-Z0-9_-]{3,100}/openai/v1)', url):
        raise ValueError('Use a RunPod HTTPS proxy or Serverless OpenAI URL without a key.')
    if not re.fullmatch(r'[a-zA-Z0-9._:/-]{1,160}', model):
        raise ValueError('Invalid model name.')
    data = json.dumps({'url': url, 'model': model}, separators=(',', ':')).encode()
    return 'PULSEPOD1.' + base64.urlsafe_b64encode(data).decode().rstrip('=')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--model', required=True, help='name served by /v1/models')
    p.add_argument('--url', help='explicit OpenAI base URL, including /v1')
    p.add_argument('--port', type=int, default=8000)
    p.add_argument('--output', default='pulsetrade-pod.png')
    args = p.parse_args()
    pod_id = os.getenv('RUNPOD_POD_ID')
    if not args.url and (not pod_id or not 1 <= args.port <= 65535):
        p.error('Set RUNPOD_POD_ID and --port, or pass --url.')
    url = args.url or f'https://{pod_id}-{args.port}.proxy.runpod.net/v1'
    try:
        value = code_for(url.rstrip('/'), args.model)
    except ValueError as exc:
        p.error(str(exc))
    try:
        import qrcode
    except ImportError:
        p.error('Install the QR encoder with python -m pip install "qrcode[pil]"')
    qr = qrcode.QRCode(border=4)
    qr.add_data(value)
    qr.make(fit=True)
    qr.make_image().save(args.output)
    qr.print_ascii(invert=True, tty=False)
    print('Scan in PulseTrade > RunPod. API key not included.', args.output)


if __name__ == '__main__':
    main()
