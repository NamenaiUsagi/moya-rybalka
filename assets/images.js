(() => {
  'use strict';

  const photoBytes = 800 * 1024;
  const videoBytes = 25 * 1024 * 1024;
  const videoFormats = {
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  };
  const videoTypes = Object.values(videoFormats);
  const videoAccept = [...videoTypes, ...Object.keys(videoFormats)].join(',');
  const isVideo = file => file.type.startsWith('video/') || Object.hasOwn(videoFormats, extension(file.name));
  const extension = name => name.slice(name.lastIndexOf('.')).toLowerCase();

  async function prepare(file, {sizes, maxBytes, square = false}) {
    if (file.size > 25 * 1024 * 1024 || file.type === 'image/svg+xml') {
      throw new Error('Выберите снимок размером до 25 МБ.');
    }
    const url = URL.createObjectURL(file);
    const source = new Image();
    try {
      source.src = url;
      try { await source.decode(); }
      catch { throw new Error('Не удалось открыть этот снимок.'); }
      const width = square ? Math.min(source.naturalWidth, source.naturalHeight) : source.naturalWidth;
      const height = square ? width : source.naturalHeight;
      const largest = Math.max(width, height);
      if (!largest || source.naturalWidth * source.naturalHeight > 80_000_000) {
        throw new Error('Не удалось открыть этот снимок.');
      }
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', {alpha: false});
      for (const [size, quality] of sizes) {
        const scale = Math.min(1, size / largest);
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(source, (source.naturalWidth - width) / 2, (source.naturalHeight - height) / 2,
          width, height, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob?.type === 'image/jpeg' && blob.size <= maxBytes) return blob;
      }
      throw new Error('Не удалось уменьшить снимок. Выберите другой файл.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const preparePhoto = file => prepare(file, {
    maxBytes: photoBytes, sizes: [[1600, .87], [1600, .73], [1280, .71], [960, .66]],
  });

  function prepareVideo(file) {
    const type = videoTypes.includes(file.type) ? file.type : videoFormats[extension(file.name)];
    if (!type || !file.size || file.size > videoBytes) {
      throw new Error('Выберите видео MP4, WebM или MOV размером до 25 МБ.');
    }
    return file.type === type ? file : file.slice(0, file.size, type);
  }

  window.FishingImages = {prepare, preparePhoto, prepareVideo, isVideo, photoBytes, videoBytes, videoAccept};
})();
