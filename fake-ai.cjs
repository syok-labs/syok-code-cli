const http = require('http');

const server = http.createServer((req, res) => {
  console.log('Request:', req.method, req.url);
  if (req.url === '/v1/chat/completions') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      console.log('Body:', body);
      const response = {
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: Date.now(),
        model: 'test-model',
        choices: [{
          index: 0,
          message: {
            role: 'assistant',
            content: JSON.stringify({ paths: ['tasks.md'] })
          },
          finish_reason: 'stop'
        }]
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
    });
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.listen(36268, () => {
  console.log('Fake AI server running on port 36268');
});
