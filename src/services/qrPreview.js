const http = require('http');

const PAGE = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Cache-Control" content="no-store">
  <title>QR WhatsApp Bot TaQue</title>
  <style>
    body { font: 16px system-ui, sans-serif; margin: 2rem auto; max-width: 36rem; padding: 0 1rem; text-align: center; }
    img { height: auto; max-width: 100%; }
    #status { color: #555; }
  </style>
</head>
<body>
  <h1>Hubungkan WhatsApp</h1>
  <img id="qr" src="/qr.png" alt="QR pairing WhatsApp">
  <p id="status">Menunggu QR baru...</p>
  <script>
    const qr = document.getElementById('qr');
    const status = document.getElementById('status');
    qr.addEventListener('load', () => { status.textContent = 'Pindai melalui WhatsApp > Perangkat tertaut.'; });
    qr.addEventListener('error', () => { status.textContent = 'QR belum tersedia atau sudah terhubung. Halaman akan mencoba lagi.'; });
    setInterval(() => { qr.src = '/qr.png?t=' + Date.now(); }, 2000);
  </script>
</body>
</html>`;

function createQrPreviewServer({ port = 3102, host = '127.0.0.1' } = {}) {
  let image = null;
  const server = http.createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store, max-age=0');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
    );

    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      response.writeHead(405).end();
      return;
    }

    const pathname = new URL(request.url, `http://${host}`).pathname;
    if (pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE);
      return;
    }

    if (pathname === '/qr.png') {
      if (!image) {
        response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }).end('QR belum tersedia.');
        return;
      }

      response.writeHead(200, { 'Content-Type': 'image/png' }).end(image);
      return;
    }

    response.writeHead(404).end();
  });

  return {
    listen() {
      return new Promise((resolve, reject) => {
        const onError = (error) => {
          server.removeListener('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve(server.address());
        };

        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, host);
      });
    },
    setImage(value) {
      if (!Buffer.isBuffer(value)) {
        throw new TypeError('QR preview image must be a Buffer.');
      }
      image = value;
    },
    clear() {
      image = null;
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
    address() {
      return server.address();
    }
  };
}

module.exports = { createQrPreviewServer };
