// ===================================================
// Total.js v5 start script
// https://www.totaljs.com
// ===================================================

// The framework is loaded from "node_modules" ($ npm install total5):
require('total5');

// Without npm: the whole framework is also available as a single file "total5.js".
// Download it from https://github.com/totaljs/framework5/blob/main/tools/total5.js,
// save it next to this script and replace the line above with:
// require('./total5.js');

const options = {};

// options.ip = '127.0.0.1';
// options.port = parseInt(process.argv[2]);
// options.unixsocket = PATH.join(F.tmpdir, 'app_name.socket');
// options.unixsocket777 = true;
// options.config = { name: 'Total.js' };
// options.sleep = 3000;
// options.inspector = 9229;
// options.watch = ['private'];
// options.livereload = 'https://yourhostname';
// options.watcher = false; // disables watcher
// options.edit = 'wss://www.yourcodeinstance.com/?id=projectname';
// options.editmcp = 'https://yourtotalmcpserverinstance.com/?id=admin';

options.release = process.argv.includes('--release');

// Service mode:
options.servicemode = process.argv.includes('--service') || process.argv.includes('--servicemode');
// options.servicemode = 'definitions,modules,config';

// Cluster:
// options.tz = 'utc';
// options.cluster = 'auto';
// options.limit = 10; // max 10. threads (works only with "auto" scaling)

Total.run(options);