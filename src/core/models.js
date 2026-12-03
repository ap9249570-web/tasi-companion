// Где лежат встроенные модели: в сборке — в папке resources/models, при запуске из исходников — в ./models.
const path = require('path');
const { app } = require('electron');

function modelsDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(__dirname, '..', '..', 'models');
}

module.exports = { modelsDir };
