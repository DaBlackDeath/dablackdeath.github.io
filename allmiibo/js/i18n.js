export const messages = {
  de: {
    upload: 'Hochladen', newFolder: 'Neuer Ordner', parentDirectory: 'Übergeordnet', delete: 'Löschen',
    refresh: 'Aktualisieren', connect: 'Verbinden', connected: 'Verbunden', connecting: 'Verbinde…',
    disconnect: 'Trennen', document: 'Datei', size: 'Größe', type: 'Typ', notes: 'Notiz', format: 'Formatieren',
    rename: 'Umbenennen', metainformation: 'Metadaten', cancel: 'Abbrechen', submit: 'OK', attribute: 'Attribut',
    hide: 'Versteckt', fileDrag: 'Dateien hierher ziehen oder ', clickToUpload: 'klicken zum Hochladen',
    fileNotice1: 'Der gesamte Dateipfad darf höchstens 63 Bytes lang sein.',
    fileNotice2: 'Der Dateiname darf höchstens 47 Bytes lang sein.',
    newName: 'Neuen Namen eingeben', folderName: 'Ordnername eingeben',
    disconnected: 'Verbindung getrennt!', connectedTo: 'Erfolgreich verbunden mit', connectFailed: 'Verbindung fehlgeschlagen',
    createFolderFailed: 'Ordner konnte nicht erstellt werden', closeUpload: 'Schließen? Die Upload-Liste wird geleert.',
    uploadFailed: 'Upload fehlgeschlagen', formatConfirm: 'Laufwerk {0} formatieren? Alle Daten werden gelöscht! Das kann ca. 10 Sekunden dauern.',
    formatFailed: 'Formatieren fehlgeschlagen', formatDone: 'Formatieren abgeschlossen',
    deleteDone: 'Datei gelöscht', deleteFailed: 'Löschen fehlgeschlagen', deleteConfirm: '{0} löschen?',
    deleteSelectedConfirm: '{0} Einträge löschen?', notice: 'Hinweis', renameFailed: 'Umbenennen fehlgeschlagen',
    metaFailed: 'Metadaten konnten nicht gespeichert werden', dfuConfirm: 'In den DFU-Modus wechseln?',
    dfuDone: 'DFU-Modus aktiv. DFU-Update-Seite öffnen?', driveUnavailable: 'Laufwerk nicht verfügbar [Fehler {0}]',
    unsupported: 'Dieser Browser unterstützt kein Web Bluetooth. Bitte Chrome oder Edge verwenden (über https:// oder localhost).',
  },
  en: {
    upload: 'Upload', newFolder: 'New folder', parentDirectory: 'Parent directory', delete: 'Delete',
    refresh: 'Refresh', connect: 'Connect', connected: 'Connected', connecting: 'Connecting…',
    disconnect: 'Disconnect', document: 'File', size: 'Size', type: 'Type', notes: 'Notes', format: 'Format',
    rename: 'Rename', metainformation: 'Meta information', cancel: 'Cancel', submit: 'OK', attribute: 'Attribute',
    hide: 'Hidden', fileDrag: 'Drag files here, or ', clickToUpload: 'click to upload',
    fileNotice1: 'The total file path may not exceed 63 bytes.',
    fileNotice2: 'The file name may not exceed 47 bytes.',
    newName: 'Enter a new name', folderName: 'Enter a folder name',
    disconnected: 'Disconnected!', connectedTo: 'Successfully connected to', connectFailed: 'Connection failed',
    createFolderFailed: 'Failed to create folder', closeUpload: 'Close? The upload list will be cleared.',
    uploadFailed: 'Upload failed', formatConfirm: 'Format drive {0}? All data will be deleted! This may take about 10 seconds.',
    formatFailed: 'Format failed', formatDone: 'Format complete',
    deleteDone: 'File deleted', deleteFailed: 'Delete failed', deleteConfirm: 'Delete {0}?',
    deleteSelectedConfirm: 'Delete {0} entries?', notice: 'Notice', renameFailed: 'Rename failed',
    metaFailed: 'Failed to update meta information', dfuConfirm: 'Enter DFU mode?',
    dfuDone: 'DFU mode entered. Open the DFU update page?', driveUnavailable: 'Drive unavailable [error {0}]',
    unsupported: 'This browser does not support Web Bluetooth. Please use Chrome or Edge (via https:// or localhost).',
  },
  zh: {
    upload: '上传', newFolder: '新建文件夹', parentDirectory: '上级目录', delete: '删除', refresh: '刷新',
    connect: '连接', connected: '已连接', connecting: '连接中...', disconnect: '断开', document: '文件', size: '大小',
    type: '类型', notes: '备注', format: '格式化', rename: '重命名', metainformation: '元信息', cancel: '取消',
    submit: '确定', attribute: '属性', hide: '隐藏', fileDrag: '将文件拖到此处，或', clickToUpload: '点击上传',
    fileNotice1: '文件路径总长度不能超过63个字节。', fileNotice2: '文件名不能超过47个字节。',
    newName: '请输入新名称', folderName: '请输入文件夹名', disconnected: '已经断开连接!', connectedTo: '已成功连接到',
    connectFailed: '连接失败', createFolderFailed: '创建文件夹失败', closeUpload: '确认关闭？关闭将清空上传记录。',
    uploadFailed: '上传失败', formatConfirm: '是否格式化 {0}？格式化会删除所有数据！可能需要10秒钟左右。',
    formatFailed: '格式化失败', formatDone: '格式化完成', deleteDone: '删除文件成功!', deleteFailed: '删除文件失败',
    deleteConfirm: '是否删除 {0}?', deleteSelectedConfirm: '是否删除 {0} 项?', notice: '提示', renameFailed: '重命名失败',
    metaFailed: '更新属性失败', dfuConfirm: '是否进入DFU模式?', dfuDone: '进入DFU模式成功，是否打开DFU升级页面？',
    driveUnavailable: '磁盘不可用[错误代码:{0}]',
    unsupported: '此浏览器不支持 Web Bluetooth，请使用 Chrome 或 Edge。',
  },
};

export function detectLocale() {
  try {
    const saved = localStorage.getItem('locale');
    if (saved && messages[saved]) return saved;
  } catch { /* ignore */ }
  const nav = (navigator.language || 'en').slice(0, 2);
  return messages[nav] ? nav : 'en';
}
