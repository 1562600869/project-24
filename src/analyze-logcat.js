#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

// ============================================================
// Logcat Activity 启动记录分析脚本
// ============================================================
//
// logcat 中 Activity 启动完成的关键日志格式（"Displayed" 行）：
//
//   <date> <time> <pid> <tid> I ActivityTaskManager: Displayed <component>: +<duration>
//   <date> <time> <pid> <tid> I ActivityManager: Displayed <component>: +<duration>
//
// 示例：
//   06-08 10:30:45.123  1000  1234 I ActivityTaskManager: Displayed com.tencent.mm/.ui.LauncherUI: +1s200ms
//   06-08 10:30:45.123  1000  1234 I ActivityManager: Displayed com.example.app/.MainActivity: +500ms
//
// 组件格式：<packageName>/<activityName> 或 <packageName>/.<shortActivityName>
//
// 耗时格式变体：
//   +500ms          纯毫秒
//   +1s200ms        秒 + 毫秒
//   +2s             纯秒
//   +1m2s300ms      分 + 秒 + 毫秒（极少见）
// ============================================================

// 匹配 "Displayed" 行并捕获组件名和耗时
const DISPLAYED_RE =
  /I\s+Activity(?:Task)?Manager:\s+Displayed\s+([\w.]+\/[\w.]+):\s+\+(.+)/;

/**
 * 将 logcat 耗时字符串解析为毫秒数
 * 支持格式: "500ms", "1s200ms", "2s", "1m2s300ms"
 */
function parseDuration(raw) {
  let ms = 0;
  const mMatch = raw.match(/(\d+)m(?!\w*s)/); // 分钟 (m 后面不紧跟 ms)
  const sMatch = raw.match(/(\d+)s/);
  const msMatch = raw.match(/(\d+)ms/);

  if (mMatch) ms += parseInt(mMatch[1], 10) * 60000;
  if (sMatch) ms += parseInt(sMatch[1], 10) * 1000;
  if (msMatch) ms += parseInt(msMatch[1], 10);
  return ms;
}

/**
 * 将毫秒数格式化为人类可读字符串
 */
function formatMs(ms) {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.round(ms)}ms`;
}

/**
 * 从日志文件提取 Activity 启动记录
 */
function extractRecords(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');
  const records = []; // { packageName, component, durationMs }

  for (const line of lines) {
    const m = line.match(DISPLAYED_RE);
    if (!m) continue;

    const component = m[1];          // e.g. com.tencent.mm/.ui.LauncherUI
    const durationMs = parseDuration(m[2]);
    const packageName = component.split('/')[0];

    records.push({ packageName, component, durationMs });
  }

  return records;
}

/**
 * 按包名聚合并排序输出 Top10
 */
function analyzeAndPrint(records) {
  // 按包名聚合
  const appMap = new Map(); // packageName -> { count, totalMs, activities: Set }

  for (const r of records) {
    let entry = appMap.get(r.packageName);
    if (!entry) {
      entry = { count: 0, totalMs: 0, activities: new Set() };
      appMap.set(r.packageName, entry);
    }
    entry.count++;
    entry.totalMs += r.durationMs;
    entry.activities.add(r.component);
  }

  // 按启动次数降序排序
  const sorted = [...appMap.entries()]
    .sort((a, b) => b[1].count - a[1].count);

  const top10 = sorted.slice(0, 10);

  // 输出表头
  console.log('='.repeat(90));
  console.log(' Top 10 活跃应用（按 Activity 启动次数排序）');
  console.log('='.repeat(90));
  console.log(
    '排名'.padEnd(6) +
    '包名'.padEnd(45) +
    '启动次数'.padEnd(10) +
    '平均耗时'.padEnd(12) +
    '总耗时'
  );
  console.log('-'.repeat(90));

  top10.forEach(([pkg, info], idx) => {
    const avgMs = info.totalMs / info.count;
    console.log(
      `${String(idx + 1).padEnd(6)}` +
      `${pkg.padEnd(45)}` +
      `${String(info.count).padEnd(10)}` +
      `${formatMs(avgMs).padEnd(12)}` +
      `${formatMs(info.totalMs)}`
    );
  });

  console.log('-'.repeat(90));
  console.log(`共解析到 ${records.length} 条 Activity 启动记录，涉及 ${appMap.size} 个应用\n`);

  // 输出每个 Top10 应用的 Activity 明细
  console.log('='.repeat(90));
  console.log(' Activity 明细');
  console.log('='.repeat(90));

  top10.forEach(([pkg, info]) => {
    console.log(`\n  ${pkg} (${info.count} 次启动)`);
    for (const act of info.activities) {
      console.log(`    - ${act}`);
    }
  });

  console.log();
}

// ---- 主流程 ----
function main() {
  const filePath = process.argv[2];

  if (!filePath) {
    console.error('用法: node analyze-logcat.js <logcat日志文件路径>');
    console.error('示例: node analyze-logcat.js sample-logcat.log');
    process.exit(1);
  }

  const resolved = path.resolve(filePath);

  if (!fs.existsSync(resolved)) {
    console.error(`文件不存在: ${resolved}`);
    process.exit(1);
  }

  console.log(`正在分析: ${resolved}\n`);

  const records = extractRecords(resolved);

  if (records.length === 0) {
    console.log('未找到任何 Activity 启动记录 (Displayed 日志)');
    process.exit(0);
  }

  analyzeAndPrint(records);
}

main();
