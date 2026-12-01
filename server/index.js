var process = require('process')
// Handle SIGINT
process.on('SIGINT', () => {
  console.info("SIGINT Received, exiting...")
  process.exit(0)
})

// Handle SIGTERM
process.on('SIGTERM', () => {
  console.info("SIGTERM Received, exiting...")
  process.exit(0)
})

const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');

// https://www.cloudflare.com/ips/
const CLOUDFLARE_RANGES = new net.BlockList();
[
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
    '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
    '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
    '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'
].forEach(cidr => { const [ip, bits] = cidr.split('/'); CLOUDFLARE_RANGES.addSubnet(ip, +bits, 'ipv4'); });
[
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
    '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'
].forEach(cidr => { const [ip, bits] = cidr.split('/'); CLOUDFLARE_RANGES.addSubnet(ip, +bits, 'ipv6'); });

// Devices on the same network share the public IPv4 (NAT), but with IPv6 each device
// has its own address. Group IPv6 by its /64 prefix, which is the local network.
function roomKey(ip) {
    if (!ip) return 'unknown';
    ip = ip.replace(/^::ffff:/, '');
    if (net.isIP(ip) !== 6) return ip;
    const [head, tail = ''] = ip.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const full = ip.includes('::') ? h.concat(Array(8 - h.length - t.length).fill('0'), t) : h;
    return full.slice(0, 4).map(x => parseInt(x, 16).toString(16)).join(':') + '::/64';
}

function roomLabel(key) {
    return require('crypto').createHash('sha256').update(key).digest('hex').slice(0, 8);
}

function isCloudflareIp(ip) {
    if (!ip) return false;
    ip = ip.replace(/^::ffff:/, '');
    const family = net.isIP(ip);
    if (!family) return false;
    return CLOUDFLARE_RANGES.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

const CLIENT_DIR = path.resolve(__dirname, '..', 'client');
const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg'
};

function createStaticServer() {
    return http.createServer((req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405);
            return res.end();
        }
        if (req.url === '/health') {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            return res.end('ok');
        }
        let pathname;
        try {
            pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        } catch (e) {
            res.writeHead(400);
            return res.end();
        }
        if (pathname.endsWith('/')) pathname += 'index.html';
        const filePath = path.join(CLIENT_DIR, pathname);
        if (!filePath.startsWith(CLIENT_DIR + path.sep)) {
            res.writeHead(403);
            return res.end();
        }
        fs.stat(filePath, (err, stat) => {
            if (err || !stat.isFile()) {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                return res.end('Not found');
            }
            const ext = path.extname(filePath).toLowerCase();
            res.writeHead(200, {
                'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
                'Content-Length': stat.size,
                'Cache-Control': 'no-cache',
                'X-Content-Type-Options': 'nosniff'
            });
            if (req.method === 'HEAD') return res.end();
            fs.createReadStream(filePath).pipe(res);
        });
    });
}

const parser = require('ua-parser-js');

// Nomes aleatórios em português (cores invariáveis em gênero)
const ANIMALS = ['Tucano', 'Arara', 'Onça', 'Capivara', 'Tamanduá', 'Jabuti', 'Boto', 'Mico', 'Quati', 'Tatu',
    'Lobo-guará', 'Sabiá', 'Beija-flor', 'Ariranha', 'Seriema', 'Gavião', 'Coruja', 'Raposa', 'Golfinho', 'Pinguim',
    'Panda', 'Coala', 'Lontra', 'Tigre', 'Leão', 'Girafa', 'Zebra', 'Canguru', 'Esquilo', 'Falcão',
    'Flamingo', 'Papagaio', 'Pavão', 'Polvo', 'Baleia', 'Tartaruga', 'Camaleão', 'Lhama', 'Alce', 'Cervo'];
const COLORS = ['Azul', 'Verde', 'Lilás', 'Rosa', 'Vinho', 'Turquesa', 'Laranja', 'Violeta', 'Coral', 'Cinza',
    'Prata', 'Bronze', 'Jade', 'Marfim', 'Grafite', 'Cobre', 'Índigo', 'Magenta', 'Escarlate', 'Âmbar',
    'Mostarda', 'Oliva', 'Salmão', 'Pérola', 'Celeste', 'Carmim', 'Lavanda', 'Esmeralda', 'Safira', 'Rubi'];

class SnapdropServer {

    constructor(port) {
        const WebSocket = require('ws');
        const httpServer = createStaticServer();
        this._wss = new WebSocket.Server({ noServer: true });
        httpServer.on('upgrade', (request, socket, head) => {
            if (!request.url.startsWith('/server')) return socket.destroy();
            this._wss.handleUpgrade(request, socket, head, ws => this._wss.emit('connection', ws, request));
        });
        this._wss.on('connection', (socket, request) => this._onConnection(new Peer(socket, request)));
        this._wss.on('headers', (headers, response) => this._onHeaders(headers, response));

        this._rooms = {};

        httpServer.listen(port, () => console.log('Academe Drop is running on port', port));
    }

    _onConnection(peer) {
        this._joinRoom(peer);
        peer.socket.on('message', message => this._onMessage(peer, message));
        peer.socket.on('close', () => this._leaveRoom(peer));
        peer.socket.on('error', console.error);
        this._keepAlive(peer);

        // send displayName
        this._send(peer, {
            type: 'display-name',
            message: {
                displayName: peer.name.displayName,
                deviceName: peer.name.deviceName
            }
        });
    }

    _onHeaders(headers, response) {
        if (response.headers.cookie && response.headers.cookie.indexOf('peerid=') > -1) return;
        response.peerId = Peer.uuid();
        headers.push('Set-Cookie: peerid=' + response.peerId + "; SameSite=Strict; Secure");
    }

    _onMessage(sender, message) {
        // Try to parse message 
        try {
            message = JSON.parse(message);
        } catch (e) {
            return; // TODO: handle malformed JSON
        }

        switch (message.type) {
            case 'disconnect':
                this._leaveRoom(sender);
                break;
            case 'pong':
                sender.lastBeat = Date.now();
                break;
            case 'rename':
                this._rename(sender, message.name);
                return;
        }

        // relay message to recipient
        if (message.to && this._rooms[sender.ip]) {
            const recipientId = message.to; // TODO: sanitize
            const recipient = this._rooms[sender.ip][recipientId];
            delete message.to;
            // add sender id
            message.sender = sender.id;
            this._send(recipient, message);
            return;
        }
    }

    _rename(peer, name) {
        name = Peer.sanitizeName(name);
        if (!name || !this._rooms[peer.ip] || this._rooms[peer.ip][peer.id] !== peer) return;
        peer.name.displayName = name;
        this._send(peer, {
            type: 'display-name',
            message: { displayName: peer.name.displayName, deviceName: peer.name.deviceName }
        });
        for (const otherPeerId in this._rooms[peer.ip]) {
            if (otherPeerId === peer.id) continue;
            this._send(this._rooms[peer.ip][otherPeerId], { type: 'peer-updated', peer: peer.getInfo() });
        }
    }

    _joinRoom(peer) {
        // if room doesn't exist, create it
        if (!this._rooms[peer.ip]) {
            this._rooms[peer.ip] = {};
        }

        // same browser already connected (e.g. a second tab): give this connection its own id
        // instead of kicking the other one, otherwise both tabs keep reconnecting forever
        if (this._rooms[peer.ip][peer.id] && this._rooms[peer.ip][peer.id] !== peer) {
            peer.id = Peer.uuid();
        }

        // notify all other peers
        for (const otherPeerId in this._rooms[peer.ip]) {
            const otherPeer = this._rooms[peer.ip][otherPeerId];
            this._send(otherPeer, {
                type: 'peer-joined',
                peer: peer.getInfo()
            });
        }

        // notify peer about the other peers
        const otherPeers = [];
        for (const otherPeerId in this._rooms[peer.ip]) {
            otherPeers.push(this._rooms[peer.ip][otherPeerId].getInfo());
        }

        this._send(peer, {
            type: 'peers',
            peers: otherPeers
        });

        // add peer to room
        this._rooms[peer.ip][peer.id] = peer;
        console.log('join', peer.ip.startsWith('sala:') ? 'sala' : peer.ip.includes(':') ? 'ipv6' : 'ipv4', 'room=' + roomLabel(peer.ip),
            'size=' + Object.keys(this._rooms[peer.ip]).length, peer.name.deviceName);
    }

    _leaveRoom(peer) {
        if (!this._rooms[peer.ip] || this._rooms[peer.ip][peer.id] !== peer) return;
        this._cancelKeepAlive(this._rooms[peer.ip][peer.id]);

        // delete the peer
        delete this._rooms[peer.ip][peer.id];

        peer.socket.terminate();
        //if room is empty, delete the room
        if (!Object.keys(this._rooms[peer.ip]).length) {
            delete this._rooms[peer.ip];
        } else {
            // notify all other peers
            for (const otherPeerId in this._rooms[peer.ip]) {
                const otherPeer = this._rooms[peer.ip][otherPeerId];
                this._send(otherPeer, { type: 'peer-left', peerId: peer.id });
            }
        }
    }

    _send(peer, message) {
        if (!peer) return;
        if (this._wss.readyState !== this._wss.OPEN) return;
        message = JSON.stringify(message);
        peer.socket.send(message, error => '');
    }

    _keepAlive(peer) {
        this._cancelKeepAlive(peer);
        var timeout = 30000;
        if (!peer.lastBeat) {
            peer.lastBeat = Date.now();
        }
        if (Date.now() - peer.lastBeat > 2 * timeout) {
            this._leaveRoom(peer);
            return;
        }

        this._send(peer, { type: 'ping' });

        peer.timerId = setTimeout(() => this._keepAlive(peer), timeout);
    }

    _cancelKeepAlive(peer) {
        if (peer && peer.timerId) {
            clearTimeout(peer.timerId);
        }
    }
}



class Peer {

    constructor(socket, request) {
        // set socket
        this.socket = socket;


        // set remote ip
        this._setIP(request);
        this._setRoomCode(request);

        // set peer id
        this._setPeerId(request)
        // is WebRTC supported ?
        this.rtcSupported = request.url.indexOf('webrtc') > -1;
        // set name 
        this._setName(request);
        // for keepalive
        this.timerId = 0;
        this.lastBeat = Date.now();
    }

    _setIP(request) {
        if (request.headers['x-forwarded-for']) {
            this.ip = request.headers['x-forwarded-for'].split(/\s*,\s*/)[0];
        } else {
            this.ip = request.connection.remoteAddress;
        }
        // Behind Cloudflare's proxy the address above is a Cloudflare edge.
        // Only trust CF-Connecting-IP when the request really came from Cloudflare,
        // otherwise anyone could spoof the header to join another network's room.
        const cfIp = request.headers['cf-connecting-ip'];
        if (cfIp && isCloudflareIp(this.ip) && net.isIP(cfIp)) {
            this.ip = cfIp;
        }
        // IPv4 and IPv6 use different values to refer to localhost
        if (this.ip == '::1' || this.ip == '::ffff:127.0.0.1') {
            this.ip = '127.0.0.1';
        }
        this.ip = roomKey(this.ip);
    }

    _setRoomCode(request) {
        // Devices that cannot discover each other by network (4G, VPN, multiple internet links)
        // can join the same room by typing the same code.
        try {
            const code = (new URL(request.url, 'http://localhost').searchParams.get('sala') || '').toUpperCase();
            if (/^[A-Z0-9]{6}$/.test(code)) this.ip = 'sala:' + code;
        } catch (e) {}
    }

    _setPeerId(request) {
        if (request.peerId) {
            this.id = request.peerId;
            return;
        }
        const match = /(?:^|;\s*)peerid=([0-9a-f-]{36})(?:;|$)/i.exec(request.headers.cookie || '');
        this.id = match ? match[1] : Peer.uuid();
    }

    toString() {
        return `<Peer id=${this.id} ip=${this.ip} rtcSupported=${this.rtcSupported}>`
    }

    _setName(req) {
        let ua = parser(req.headers['user-agent']);

        const os = ua.os && ua.os.name ? ua.os.name.replace('Mac OS', 'Mac') : '';
        const isHandheld = ua.device.type === 'mobile' || ua.device.type === 'tablet';
        const detail = (isHandheld && ua.device.model) || ua.browser.name || ua.device.model || '';
        const deviceName = [os, detail].filter(Boolean).join(' ') || 'Dispositivo';

        let displayName = '';
        try {
            const requested = new URL(req.url, 'http://localhost').searchParams.get('name');
            displayName = Peer.sanitizeName(requested);
        } catch (e) {}
        if (!displayName) {
            const seed = Math.abs(this.id.hashCode());
            displayName = ANIMALS[seed % ANIMALS.length] + ' ' + COLORS[Math.floor(seed / ANIMALS.length) % COLORS.length];
        }

        this.name = {
            model: ua.device.model,
            os: ua.os.name,
            browser: ua.browser.name,
            type: ua.device.type,
            deviceName,
            displayName
        };
    }

    static sanitizeName(name) {
        if (typeof name !== 'string') return '';
        return name.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 32);
    }

    getInfo() {
        return {
            id: this.id,
            name: this.name,
            rtcSupported: this.rtcSupported
        }
    }

    // return uuid of form xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
    static uuid() {
        let uuid = '',
            ii;
        for (ii = 0; ii < 32; ii += 1) {
            switch (ii) {
                case 8:
                case 20:
                    uuid += '-';
                    uuid += (Math.random() * 16 | 0).toString(16);
                    break;
                case 12:
                    uuid += '-';
                    uuid += '4';
                    break;
                case 16:
                    uuid += '-';
                    uuid += (Math.random() * 4 | 8).toString(16);
                    break;
                default:
                    uuid += (Math.random() * 16 | 0).toString(16);
            }
        }
        return uuid;
    };
}

Object.defineProperty(String.prototype, 'hashCode', {
  value: function() {
    var hash = 0, i, chr;
    for (i = 0; i < this.length; i++) {
      chr   = this.charCodeAt(i);
      hash  = ((hash << 5) - hash) + chr;
      hash |= 0; // Convert to 32bit integer
    }
    return hash;
  }
});

const server = new SnapdropServer(process.env.PORT || 3000);
