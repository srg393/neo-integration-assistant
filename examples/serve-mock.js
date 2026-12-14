'use strict';
// Starts the local mock PIM and webshop on port 4010 for trying the example flow.
require('../test/mock-server').start(4010).then((m) => console.log('Mock PIM and webshop on ' + m.url));
