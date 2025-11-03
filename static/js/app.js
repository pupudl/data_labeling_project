import * as THREE from 'https://unpkg.com/three@0.160.0/build/three.module.js';
import { OrbitControls } from 'https://unpkg.com/three@0.160.0/examples/jsm/controls/OrbitControls.js';
import { BVHLoader } from 'https://unpkg.com/three@0.160.0/examples/jsm/loaders/BVHLoader.js';

// 兼容 ES Module 环境下的全局 axios
const axios = window.axios;

let scene, camera, renderer, controls;
let mixer = null;
let clock = new THREE.Clock();
let currentClip = null;
let skeletonHelper = null;
let currentTask = null;
let isPlaying = false;
let totalFrames = 0;

async function initThree() {
  const container = document.getElementById('threeContainer');
  const width = container.clientWidth;
  const height = container.clientHeight;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x111111);

  camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 1000);
  camera.position.set(0, 150, 200);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(width, height);
  container.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 90, 0);
  controls.update();

  // 添加灯光
  const light = new THREE.DirectionalLight(0xffffff, 1);
  light.position.set(0, 200, 100);
  scene.add(light);
  scene.add(new THREE.AmbientLight(0xffffff, 0.4));

  // 添加网格辅助
  const gridHelper = new THREE.GridHelper(400, 20);
  scene.add(gridHelper);

  // 添加坐标轴辅助
  const axesHelper = new THREE.AxesHelper(100);
  scene.add(axesHelper);

  window.addEventListener('resize', onResize);
  animate();
}

function onResize() {
  const container = document.getElementById('threeContainer');
  const width = container.clientWidth;
  const height = container.clientHeight;
  if (!renderer || !camera) return;
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
}

function animate() {
  requestAnimationFrame(animate);
  const delta = clock.getDelta();
  if (mixer && isPlaying) {
    mixer.update(delta);
    updateFrameInfo();
  }
  renderer && renderer.render(scene, camera);
}

function clearBVH() {
  if (skeletonHelper) {
    scene.remove(skeletonHelper);
    skeletonHelper = null;
  }
  if (mixer) {
    mixer.stopAllAction();
    mixer = null;
  }
  currentClip = null;
  totalFrames = 0;
  updateRanges(0);
}

// 修复BVH加载函数，确保骨骼居于坐标轴原点
async function loadBVH(url) {
  clearBVH();
  const loader = new BVHLoader();

  return new Promise((resolve, reject) => {
    const onProgress = (xhr) => {
      if (xhr.lengthComputable) {
        const percentComplete = (xhr.loaded / xhr.total) * 100;
        setStatus(`加载BVH文件: ${Math.round(percentComplete)}%`);
      }
    };

    loader.load(
      url,
      (result) => {
        try {
          const skeleton = result.skeleton;
          currentClip = result.clip;

          // 创建骨骼容器
          const boneContainer = new THREE.Group();
          boneContainer.add(skeleton.bones[0]);

          // ✅ 强制根骨骼位于坐标轴原点
          skeleton.bones[0].position.set(0, 0, 0);
          scene.add(boneContainer);

          // 辅助线
          skeletonHelper = new THREE.SkeletonHelper(skeleton.bones[0]);
          skeletonHelper.skeleton = skeleton;
          scene.add(skeletonHelper);

          // 创建动画混合器
          mixer = new THREE.AnimationMixer(boneContainer);
          const action = mixer.clipAction(currentClip);
          action.play();
          isPlaying = false;

          // 帧数估算
          const fps = 30;
          totalFrames = Math.max(0, Math.floor(currentClip.duration * fps));
          updateRanges(totalFrames);

          setStatus('BVH文件加载成功', 'success');
          resolve();
        } catch (error) {
          console.error('BVH处理错误:', error);
          setStatus('BVH文件处理失败: ' + error.message, 'error');
          reject(error);
        }
      },
      onProgress,
      (err) => {
        console.error('BVH加载失败:', err);
        let errorMsg = 'BVH文件加载失败';
        if (err.message) {
          errorMsg += ': ' + err.message;
        } else if (err.status === 404) {
          errorMsg = 'BVH文件不存在 (404错误)';
        } else if (err.status === 403) {
          errorMsg = '无权限访问BVH文件 (403错误)';
        } else if (err.status === 0) {
          errorMsg = '网络连接错误，无法加载BVH文件';
        }
        setStatus(errorMsg, 'error');
        reject(err);
      }
    );
  });
}

function updateRanges(total) {
  const startInput = document.getElementById('startFrame');
  const endInput = document.getElementById('endFrame');
  const rangeStart = document.getElementById('rangeStart');
  const rangeEnd = document.getElementById('rangeEnd');

  startInput.max = String(total);
  endInput.max = String(total);
  rangeStart.max = String(total);
  rangeEnd.max = String(total);

  startInput.value = '0';
  endInput.value = String(total);
  rangeStart.value = '0';
  rangeEnd.value = String(total);
  updateFrameInfo(0, total);
}

function updateFrameInfo(cur = null, total = null) {
  const el = document.getElementById('frameInfo');
  const totalVal = total !== null ? total : totalFrames;
  let curVal = 0;
  if (mixer && currentClip) {
    const fps = 30;
    const time = mixer.time % currentClip.duration;
    curVal = Math.floor(time * fps);
  }
  el.textContent = `${cur !== null ? cur : curVal}/${totalVal}`;
}

function bindUI() {
  const btnFetch = document.getElementById('btnFetchTask');
  const btnResync = document.getElementById('btnResync');
  const btnPlay = document.getElementById('btnPlay');
  const btnSubmit = document.getElementById('btnSubmit');
  const btnRelease = document.getElementById('btnRelease');
  const startInput = document.getElementById('startFrame');
  const endInput = document.getElementById('endFrame');
  const rangeStart = document.getElementById('rangeStart');
  const rangeEnd = document.getElementById('rangeEnd');

  btnFetch.addEventListener('click', fetchTask);
  btnResync.addEventListener('click', resyncTasks);
  btnPlay.addEventListener('click', togglePlay);
  btnSubmit.addEventListener('click', submitAnnotation);
  btnRelease.addEventListener('click', releaseTask);

  const syncFromNumbers = () => {
    let s = parseInt(startInput.value || '0');
    let e = parseInt(endInput.value || '0');
    s = Math.max(0, Math.min(s, totalFrames));
    e = Math.max(s, Math.min(e, totalFrames));
    rangeStart.value = String(s);
    rangeEnd.value = String(e);
  };

  const syncFromRanges = () => {
    let s = parseInt(rangeStart.value || '0');
    let e = parseInt(rangeEnd.value || '0');
    if (e < s) e = s;
    startInput.value = String(s);
    endInput.value = String(e);
  };

  startInput.addEventListener('input', syncFromNumbers);
  endInput.addEventListener('input', syncFromNumbers);
  rangeStart.addEventListener('input', syncFromRanges);
  rangeEnd.addEventListener('input', syncFromRanges);
}

function togglePlay() {
  isPlaying = !isPlaying;
  setStatus(isPlaying ? '播放中' : '已暂停');
}

async function resyncTasks() {
  try {
    setStatus('正在刷新任务...');
    await axios.post('/api/resync');
    await fetchStats();
    setStatus('任务已刷新', 'success');
  } catch (e) {
    console.error('刷新失败:', e);
    setStatus('刷新失败: ' + (e.response?.data?.error || e.message), 'error');
  }
}

async function fetchStats() {
  try {
    const { data } = await axios.get('/api/stats');
    const el = document.getElementById('stats');
    el.textContent = `总:${data.total} 待:${data.unassigned} 领:${data.assigned} 完:${data.completed}`;
  } catch (e) {
    console.error('获取统计信息失败:', e);
  }
}

async function fetchTask() {
  const annotator = document.getElementById('annotatorId').value.trim();
  if (!annotator) return setStatus('请输入标注员ID', 'error');

  setStatus('请求任务中...');
  try {
    const { data } = await axios.get('/api/next_task', { params: { annotator } });
    if (!data.task) {
      setStatus('暂无可分配任务');
      return;
    }
    currentTask = data.task;
    setStatus(`已分配任务: ${currentTask.filename}，正在加载BVH文件...`);

    // 添加超时处理
    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('BVH文件加载超时')), 30000);
    });

    await Promise.race([loadBVH(currentTask.bvh_url), timeoutPromise]);
    fetchStats();
  } catch (e) {
    console.error('请求任务失败:', e);
    setStatus('请求任务失败: ' + (e.response?.data?.error || e.message), 'error');

    // 如果任务分配成功但BVH加载失败，释放任务
    if (currentTask) {
      try {
        await axios.post('/api/release_task', {
          task_id: currentTask.id,
          annotator: document.getElementById('annotatorId').value.trim()
        });
        currentTask = null;
        setStatus('由于BVH文件加载失败，任务已自动释放', 'error');
      } catch (releaseError) {
        console.error('释放任务失败:', releaseError);
      }
    }
  }
}

async function submitAnnotation() {
  if (!currentTask) return setStatus('请先领取任务', 'error');

  const annotator = document.getElementById('annotatorId').value.trim();
  const s = parseInt(document.getElementById('startFrame').value || '0');
  const e = parseInt(document.getElementById('endFrame').value || '0');
  const inPlace = document.getElementById('inPlace').checked;
  const description = document.getElementById('description').value.trim();

  if (!annotator) return setStatus('请输入标注员ID', 'error');
  if (e <= s) return setStatus('结束帧必须大于开始帧', 'error');
  if (!description) return setStatus('请输入动作描述', 'error');

  try {
    setStatus('提交中...');
    await axios.post('/api/submit_annotation', {
      task_id: currentTask.id,
      annotator,
      start_frame: s,
      end_frame: e,
      in_place: inPlace,
      description,
    });
    setStatus('提交成功', 'success');
    currentTask = null;
    clearBVH();
    fetchStats();
  } catch (e) {
    console.error('提交失败:', e);
    setStatus('提交失败: ' + (e.response?.data?.error || e.message), 'error');
  }
}

async function releaseTask() {
  if (!currentTask) return setStatus('无任务可释放', 'error');

  const annotator = document.getElementById('annotatorId').value.trim();
  if (!annotator) return setStatus('请输入标注员ID', 'error');

  try {
    setStatus('释放任务中...');
    await axios.post('/api/release_task', { task_id: currentTask.id, annotator });
    setStatus('已释放任务', 'success');
    currentTask = null;
    clearBVH();
    fetchStats();
  } catch (e) {
    console.error('释放失败:', e);
    setStatus('释放失败: ' + (e.response?.data?.error || e.message), 'error');
  }
}

function setStatus(msg, type = '') {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.className = 'status';
  if (type) el.classList.add(type);
}

// 初始化应用
window.addEventListener('DOMContentLoaded', async () => {
  try {
    await initThree();
    bindUI();
    await fetchStats();
    setStatus('应用已就绪，请输入标注员ID并请求任务');
  } catch (error) {
    console.error('初始化失败:', error);
    setStatus('应用初始化失败: ' + error.message, 'error');
  }
});