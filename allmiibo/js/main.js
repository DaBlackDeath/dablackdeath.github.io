import * as ble from './ble.js';
import * as proto from './protocol.js';
import { messages, detectLocale } from './i18n.js';

const { createApp, reactive, ref, computed, onMounted } = Vue;
const { ElMessage, ElMessageBox, ElNotification } = ElementPlus;

const DFU_URL = 'https://thegecko.github.io/web-bluetooth-dfu/examples/web.html';

const App = {
  setup() {
    const locale = ref(detectLocale());
    const t = (key, ...args) => {
      let s = messages[locale.value][key] ?? messages.en[key] ?? key;
      args.forEach((a, i) => { s = s.replace(`{${i}}`, a); });
      return s;
    };
    const setLocale = l => {
      locale.value = l;
      try { localStorage.setItem('locale', l); } catch { /* ignore */ }
    };

    const state = reactive({
      supported: ble.isSupported(),
      connected: false,
      connecting: false,
      version: '',
      deviceName: 'Pixl.js',
      loading: false,
      dir: '',          // '' = drive list, else e.g. "E:/" or "E:/amiibo"
      rows: [],
      selection: [],
      uploadVisible: false,
      folderVisible: false,
      folderName: '',
      renameVisible: false,
      renameRow: null,
      newName: '',
      metaVisible: false,
      meta: { row: null, name: '', notes: '', hide: false },
    });

    const uploadRef = ref(null);
    const atDriveList = computed(() => state.dir === '');
    const fileOpsDisabled = computed(() => !state.connected || atDriveList.value);

    const connBtnText = computed(() =>
      state.connecting ? t('connecting') : state.connected ? t('disconnect') : t('connect'));

    // ---------- helpers ----------
    const fmtSize = n =>
      n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(2)} KB` : `${(n / 1048576).toFixed(2)} MB`;

    const joinPath = (dir, name) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`);

    const errMsg = e => (e && e.message) || String(e);

    // ---------- listing ----------
    async function loadDrives() {
      state.loading = true;
      try {
        const res = await proto.driveList();
        state.rows = (res.data || []).map(d => ({
          name: `${d.label}:/ [${d.name}]`,
          label: d.label,
          size: d.status === 0 ? `${fmtSize(d.used)} / ${fmtSize(d.total)}` : t('driveUnavailable', d.status),
          type: 'DRIVE',
          notes: '',
        }));
      } catch (e) {
        ElMessage.error(errMsg(e));
      } finally {
        state.loading = false;
      }
    }

    async function loadDir() {
      state.loading = true;
      try {
        const res = await proto.readDir(state.dir);
        if (res.status === 0) {
          state.rows = res.data.map(f => ({
            name: f.name,
            size: fmtSize(f.size),
            type: f.type === 0 ? 'REG' : 'DIR',
            notes: f.meta.notes,
            hide: f.meta.flags.hide,
          }));
        } else {
          ElMessage.error(`readDir [${res.status}]`);
        }
      } catch (e) {
        ElMessage.error(errMsg(e));
      } finally {
        state.loading = false;
      }
    }

    const refresh = () => (atDriveList.value ? loadDrives() : loadDir());

    function openRow(row) {
      if (row.type === 'DRIVE') {
        state.dir = `${row.label}:/`;
        loadDir();
      } else if (row.type === 'DIR') {
        state.dir = joinPath(state.dir, row.name);
        loadDir();
      }
    }

    function goUp() {
      const drive = state.dir.substring(0, 2);   // "E:"
      const rest = state.dir.substring(2);        // "/amiibo/x"
      if (rest === '/') {
        state.dir = '';
        loadDrives();
      } else {
        const i = rest.lastIndexOf('/');
        state.dir = i === 0 ? `${drive}/` : drive + rest.substring(0, i);
        loadDir();
      }
    }

    // ---------- connection ----------
    function toggleConnect() {
      if (state.connected) {
        ble.disconnect();
      } else {
        state.connecting = true;
        ble.connect();
      }
    }

    async function onConnected(e) {
      state.connecting = false;
      state.connected = true;
      if (e.detail) state.deviceName = e.detail;
      try {
        const res = await proto.getVersion();
        state.version = `${t('connected')} · ver: ${res.data.ver}`;
        ElNotification({ title: state.deviceName, message: `${t('connectedTo')} ${state.deviceName}!`, type: 'success' });
      } catch (err) {
        ElMessage.error(errMsg(err));
      }
      state.dir = '';
      loadDrives();
    }

    function resetState() {
      state.connecting = false;
      state.connected = false;
      state.version = '';
      state.loading = false;
      state.rows = [];
      state.dir = '';
    }

    function onDisconnected() {
      const wasConnected = state.connected;
      resetState();
      if (wasConnected) {
        ElNotification({ title: state.deviceName, message: `${state.deviceName} ${t('disconnected')}`, type: 'error' });
      }
    }

    function onConnectError(e) {
      resetState();
      if (e.detail?.name === 'NotFoundError') return; // user cancelled chooser
      ElNotification({ title: 'Pixl.js', message: `${t('connectFailed')}: ${errMsg(e.detail)}`, type: 'error', duration: 5000 });
    }

    // ---------- actions ----------
    async function enterDfu() {
      try {
        await ElMessageBox.confirm(t('dfuConfirm'), t('notice'),
          { confirmButtonText: t('submit'), cancelButtonText: t('cancel'), type: 'warning' });
      } catch { return; }
      try {
        await proto.enterDfu();
      } catch (e) {
        // Device may reboot before answering; treat as success.
        console.warn(e);
      }
      try {
        await ElMessageBox.confirm(t('dfuDone'), t('notice'),
          { confirmButtonText: t('submit'), cancelButtonText: t('cancel'), type: 'success' });
        window.location.href = DFU_URL;
      } catch { /* cancelled */ }
    }

    function openNewFolder() {
      state.folderName = '';
      state.folderVisible = true;
    }

    async function createFolder() {
      state.folderVisible = false;
      const name = state.folderName.trim();
      if (!name) return;
      state.loading = true;
      try {
        const res = await proto.createDir(joinPath(state.dir, name));
        if (res.status !== 0) ElMessage.error(`${t('createFolderFailed')} [${res.status}]`);
      } catch (e) {
        ElMessage.error(`${t('createFolderFailed')} [${errMsg(e)}]`);
      }
      await loadDir();
    }

    async function deleteSelected() {
      const sel = state.selection.slice();
      if (sel.length === 0) return;
      try {
        await ElMessageBox.confirm(t('deleteSelectedConfirm', sel.length), t('notice'),
          { confirmButtonText: t('submit'), cancelButtonText: t('cancel'), type: 'warning' });
      } catch { return; }
      state.loading = true;
      for (const row of sel) {
        try {
          const res = await proto.remove(joinPath(state.dir, row.name));
          if (res.status !== 0) ElMessage.error(`${row.name}: ${t('deleteFailed')} [${res.status}]`);
        } catch (e) {
          ElMessage.error(`${row.name}: ${t('deleteFailed')} [${errMsg(e)}]`);
        }
      }
      await loadDir();
    }

    async function deleteRow(row) {
      try {
        await ElMessageBox.confirm(t('deleteConfirm', row.name), t('notice'),
          { confirmButtonText: t('submit'), cancelButtonText: t('cancel'), type: 'warning' });
      } catch { return; }
      state.loading = true;
      try {
        const res = await proto.remove(joinPath(state.dir, row.name));
        if (res.status === 0) ElMessage.success(t('deleteDone'));
        else ElMessage.error(`${row.name}: ${t('deleteFailed')} [${res.status}]`);
      } catch (e) {
        ElMessage.error(`${row.name}: ${t('deleteFailed')} [${errMsg(e)}]`);
      }
      await loadDir();
    }

    function openRename(row) {
      state.renameRow = row;
      state.newName = row.name;
      state.renameVisible = true;
    }

    async function doRename() {
      state.renameVisible = false;
      const row = state.renameRow;
      const name = state.newName.trim();
      if (!row || !name || name === row.name) return;
      state.loading = true;
      try {
        const res = await proto.rename(joinPath(state.dir, row.name), joinPath(state.dir, name));
        if (res.status !== 0) ElMessage.error(`${t('renameFailed')} [${res.status}]`);
      } catch (e) {
        ElMessage.error(`${t('renameFailed')} [${errMsg(e)}]`);
      }
      await loadDir();
    }

    function openMeta(row) {
      Object.assign(state.meta, { row, name: row.name, notes: row.notes || '', hide: !!row.hide });
      state.metaVisible = true;
    }

    async function saveMeta() {
      const m = state.meta;
      try {
        const res = await proto.updateMeta(joinPath(state.dir, m.name), { notes: m.notes, flags: { hide: m.hide } });
        if (res.status === 0) {
          m.row.notes = m.notes;
          m.row.hide = m.hide;
          state.metaVisible = false;
        } else {
          ElMessage.error(`${t('metaFailed')} [${res.status}]`);
        }
      } catch (e) {
        ElMessage.error(errMsg(e));
      }
    }

    async function formatDrive(row) {
      try {
        await ElMessageBox.confirm(t('formatConfirm', row.name), t('notice'),
          { confirmButtonText: t('submit'), cancelButtonText: t('cancel'), type: 'warning' });
      } catch { return; }
      state.loading = true;
      try {
        const res = await proto.driveFormat(row.label);
        if (res.status === 0) ElMessage.success(`${row.name}: ${t('formatDone')}`);
        else ElMessage.error(`${row.name}: ${t('formatFailed')} [${res.status}]`);
      } catch (e) {
        ElMessage.error(`${row.name}: ${t('formatFailed')} [${errMsg(e)}]`);
      }
      await loadDrives();
    }

    function onRowCommand(cmd, row) {
      ({ delete: deleteRow, rename: openRename, meta: openMeta, format: formatDrive })[cmd]?.(row);
    }

    // ---------- upload ----------
    function uploadRequest(opt) {
      const path = joinPath(state.dir, opt.file.name);
      return proto.uploadFile(path, opt.file, (done, total) => {
        opt.onProgress({ percent: total ? (done / total) * 100 : 100 });
      });
    }

    function uploadError(err, file) {
      ElMessage.error(`${file.name}: ${t('uploadFailed')}: ${errMsg(err)}`);
    }

    async function closeUpload(done) {
      try {
        await ElMessageBox.confirm(t('closeUpload'), t('notice'),
          { confirmButtonText: t('submit'), cancelButtonText: t('cancel') });
      } catch { return; }
      uploadRef.value?.clearFiles();
      done();
      loadDir();
    }

    onMounted(() => {
      proto.init();
      ble.bus.addEventListener('connected', onConnected);
      ble.bus.addEventListener('disconnected', onDisconnected);
      ble.bus.addEventListener('connect_error', onConnectError);
    });

    return {
      t, locale, setLocale, state, uploadRef, atDriveList, fileOpsDisabled, connBtnText,
      refresh, openRow, goUp, toggleConnect, enterDfu, openNewFolder, createFolder, deleteSelected,
      doRename, saveMeta, onRowCommand, uploadRequest, uploadError, closeUpload,
    };
  },

  template: /* html */ `
    <el-select class="lang-switch" :model-value="locale" @update:model-value="setLocale" size="small">
      <el-option label="Deutsch" value="de" />
      <el-option label="English" value="en" />
      <el-option label="中文" value="zh" />
    </el-select>

    <h1 class="header">Web Bluetooth Transmission</h1>

    <el-alert v-if="!state.supported" class="unsupported" type="error" :title="t('unsupported')" :closable="false" show-icon />

    <div class="toolbar">
      <div class="group">
        <el-button type="primary" :disabled="fileOpsDisabled" @click="state.uploadVisible = true">
          <el-icon><UploadFilled /></el-icon>&nbsp;{{ t('upload') }}
        </el-button>
        <el-button-group>
          <el-button :disabled="fileOpsDisabled" @click="openNewFolder">
            <el-icon><Plus /></el-icon>&nbsp;{{ t('newFolder') }}
          </el-button>
          <el-button type="danger" :disabled="fileOpsDisabled || state.selection.length === 0" @click="deleteSelected">
            <el-icon><Delete /></el-icon>&nbsp;{{ t('delete') }}
          </el-button>
        </el-button-group>
        <el-button-group>
          <el-button :disabled="fileOpsDisabled" @click="goUp">
            <el-icon><Top /></el-icon>&nbsp;{{ t('parentDirectory') }}
          </el-button>
          <el-button :disabled="!state.connected" @click="refresh">
            <el-icon><Refresh /></el-icon>&nbsp;{{ t('refresh') }}
          </el-button>
        </el-button-group>
      </div>
      <div class="group">
        <el-tag v-if="state.version" type="success" size="large">{{ state.version }}</el-tag>
        <el-button-group>
          <el-button type="info" :disabled="!state.connected" @click="enterDfu">
            <el-icon><Cpu /></el-icon>&nbsp;DFU
          </el-button>
          <el-button :type="state.connected ? 'success' : ''" :loading="state.connecting"
                     :disabled="!state.supported" @click="toggleConnect">
            <el-icon v-if="!state.connecting"><Connection /></el-icon>&nbsp;{{ connBtnText }}
          </el-button>
        </el-button-group>
      </div>
    </div>

    <div class="folder-path">
      <el-breadcrumb separator="/">
        <el-breadcrumb-item>{{ state.dir }}</el-breadcrumb-item>
      </el-breadcrumb>
    </div>

    <el-table v-loading="state.loading" element-loading-text="loading.." :data="state.rows"
              style="width: 100%" height="400" cell-class-name="file-cell"
              :default-sort="{ prop: 'name', order: 'ascending' }"
              @selection-change="s => state.selection = s">
      <el-table-column type="selection" width="42" :selectable="row => row.type !== 'DRIVE'" />
      <el-table-column prop="name" :label="t('document')" sortable min-width="260">
        <template #default="{ row }">
          <div class="name-cell">
            <el-icon>
              <Folder v-if="row.type === 'DIR'" />
              <Document v-else-if="row.type === 'REG'" />
              <MessageBox v-else />
            </el-icon>
            <el-link :underline="false" @click="openRow(row)">{{ row.name }}</el-link>
          </div>
        </template>
      </el-table-column>
      <el-table-column prop="size" :label="t('size')" sortable width="170" />
      <el-table-column prop="type" :label="t('type')" sortable width="80" />
      <el-table-column prop="notes" :label="t('notes')" sortable min-width="120" />
      <el-table-column fixed="right" width="44">
        <template #default="{ row }">
          <el-dropdown trigger="click" @command="c => onRowCommand(c, row)">
            <el-icon style="cursor:pointer"><ArrowDown /></el-icon>
            <template #dropdown>
              <el-dropdown-menu>
                <template v-if="row.type !== 'DRIVE'">
                  <el-dropdown-item command="delete">{{ t('delete') }}</el-dropdown-item>
                  <el-dropdown-item command="rename">{{ t('rename') }}</el-dropdown-item>
                  <el-dropdown-item command="meta">{{ t('metainformation') }}</el-dropdown-item>
                </template>
                <el-dropdown-item v-else command="format">{{ t('format') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </template>
      </el-table-column>
    </el-table>

    <!-- Meta -->
    <el-dialog v-model="state.metaVisible" :title="t('metainformation')" width="min(420px, 92vw)">
      <el-form label-width="90px">
        <el-form-item :label="t('notes')">
          <el-input v-model="state.meta.notes" maxlength="90" show-word-limit />
        </el-form-item>
        <el-form-item :label="t('attribute')">
          <el-checkbox v-model="state.meta.hide" :label="t('hide')" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="state.metaVisible = false">{{ t('cancel') }}</el-button>
        <el-button type="primary" @click="saveMeta">{{ t('submit') }}</el-button>
      </template>
    </el-dialog>

    <!-- Upload -->
    <el-dialog v-model="state.uploadVisible" :title="t('upload')" width="min(480px, 92vw)" :before-close="closeUpload">
      <el-upload ref="uploadRef" drag multiple action="#" :http-request="uploadRequest" :on-error="uploadError">
        <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
        <div class="el-upload__text">{{ t('fileDrag') }}<em>{{ t('clickToUpload') }}</em></div>
        <template #tip>
          <div class="el-upload__tip">
            <ul>
              <li>{{ t('fileNotice1') }}</li>
              <li>{{ t('fileNotice2') }}</li>
            </ul>
          </div>
        </template>
      </el-upload>
    </el-dialog>

    <!-- New folder -->
    <el-dialog v-model="state.folderVisible" :title="t('folderName')" width="min(420px, 92vw)">
      <el-input v-model="state.folderName" autocomplete="off" @keyup.enter="createFolder" />
      <template #footer>
        <el-button @click="state.folderVisible = false">{{ t('cancel') }}</el-button>
        <el-button type="primary" @click="createFolder">{{ t('submit') }}</el-button>
      </template>
    </el-dialog>

    <!-- Rename -->
    <el-dialog v-model="state.renameVisible" :title="t('rename')" width="min(420px, 92vw)">
      <el-input v-model="state.newName" :placeholder="t('newName')" @keyup.enter="doRename" />
      <template #footer>
        <el-button @click="state.renameVisible = false">{{ t('cancel') }}</el-button>
        <el-button type="primary" @click="doRename">{{ t('submit') }}</el-button>
      </template>
    </el-dialog>
  `,
};

const app = createApp(App);
for (const [name, comp] of Object.entries(ElementPlusIconsVue)) app.component(name, comp);
app.use(ElementPlus).mount('#app');
