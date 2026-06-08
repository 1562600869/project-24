#!/usr/bin/env node

/**
 * Android logcat Activity 启动分析器
 *
 * 读取 adb logcat 输出日志文件，提取所有 Activity 启动记录（含包名和启动时间），
 * 按启动次数排序输出 Top10 活跃应用，并统计平均启动耗时。
 *
 * 用法：node parse-logcat.js [logcat文件路径]
 *
 * logcat 中 Activity 启动的关键日志格式：
 *   - Displayed 行（核心）：
 *     ActivityManager: Displayed com.example.app/.MainActivity: +1s234ms
 *     ActivityTaskManager: Displayed com.example.app/.MainActivity: +567ms
 *   - 时间格式：+1m23s456ms / +1s234ms / +567ms
 */

const fs = require('fs');
const path = require('path');

// ============================================================
// 1. 解析 logcat 时间格式为毫秒数
// ============================================================

/**
 * 将 logcat 时间字符串解析为毫秒数
 * 支持格式: "+1m23s456ms", "+1s234ms", "+567ms", "+1m0s0ms"
 * @param {string} timeStr - 时间字符串，如 "+1s234ms"
 * @returns {number} 毫秒数
 */
function parseTimeToMs(timeStr) {
  let ms = 0;
  let remaining = timeStr.replace('+', '').trim();

  // 分钟: 匹配 "Xm" 但后面不能紧跟 "s"（避免匹配 "ms" 中的 m）
  const mMatch = remaining.match(/^(\d+)m(?!s)/);
  if (mMatch) {
    ms += parseInt(mMatch[1], 10) * 60 * 1000;
    remaining = remaining.substring(mMatch[0].length);
  }

  // 秒: 匹配 "Xs" 且后面还有内容（排除纯秒数 "Xs" 在末尾的情况也要处理）
  const sMatch = remaining.match(/^(\d+)s/);
  if (sMatch) {
    ms += parseInt(sMatch[1], 10) * 1000;
    remaining = remaining.substring(sMatch[0].length);
  }

  // 毫秒: 匹配 "Xms"
  const msMatch = remaining.match(/^(\d+)ms/);
  if (msMatch) {
    ms += parseInt(msMatch[1], 10);
  }

  return ms;
}

// ============================================================
// 2. 从一行日志中提取 Activity 启动信息
// ============================================================

/**
 * 匹配 ActivityManager / ActivityTaskManager 的 Displayed 行
 *
 * 示例行：
 *   06-08 10:23:45.123  1234  5678 I ActivityManager: Displayed com.example.app/.MainActivity: +1s234ms
 *   06-08 10:23:45.123  1234  5678 I ActivityTaskManager: Displayed com.example.app/.MainActivity: +1s234ms
 *
 * 正则分组：
 *   $1 = 完整组件名（如 com.example.app/.MainActivity）
 *   $2 = 时间字符串（如 +1s234ms）
 */
const DISPLAYED_REGEX =
  /Activity(?:Task)?Manager:\s+Displayed\s+([\w.]+\/[\w.]+):\s+(\+[\dm s.]+)/i;

/**
 * 可选：匹配 "Fully drawn" 行，作为补充
 * ActivityManager: Fully drawn com.example.app/.MainActivity: +2s345ms
 */
const FULLY_DRAWN_REGEX =
  /Activity(?:Task)?Manager:\s+Fully drawn\s+([\w.]+\/[\w.]+):\s+(\+[\dm s.]+)/i;

/**
 * 从单行日志中提取启动记录
 * @param {string} line - logcat 的一行
 * @returns {{ component: string, packageName: string, activityName: string, timeMs: number } | null}
 */
function extractLaunchRecord(line) {
  // 优先匹配 Displayed
  let match = line.match(DISPLAYED_REGEX);
  if (!match) {
    match = line.match(FULLY_DRAWN_REGEX);
    if (!match) return null;
  }

  const component = match[1]; // e.g. "com.example.app/.MainActivity"
  const timeStr = match[2]; // e.g. "+1s234ms"

  // 提取包名和 Activity 名
  const slashIdx = component.indexOf('/');
  const packageName = component.substring(0, slashIdx);
  let activityName = component.substring(slashIdx + 1);

  // 处理缩写形式：com.example.app/.MainActivity -> com.example.app.MainActivity
  if (activityName.startsWith('.')) {
    activityName = packageName + activityName;
  }

  const timeMs = parseTimeToMs(timeStr);

  return { component, packageName, activityName, timeMs, timeStr };
}

// ============================================================
// 3. 主逻辑：读取日志、统计、输出
// ============================================================

function main() {
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.log('用法: node parse-logcat.js <logcat日志文件路径>');
    console.log('');
    console.log('示例:');
    console.log('  adb logcat -d > logcat.txt');
    console.log('  node parse-logcat.js logcat.txt');
    process.exit(1);
  }

  const logFilePath = path.resolve(args[0]);

  if (!fs.existsSync(logFilePath)) {
    console.error(`错误: 文件不存在 - ${logFilePath}`);
    process.exit(1);
  }

  const content = fs.readFileSync(logFilePath, 'utf-8');
  const lines = content.split('\n');

  console.log(`\n正在解析日志文件: ${logFilePath}`);
  console.log(`总行数: ${lines.length}\n`);

  // 统计数据结构: { packageName: { count, totalTimeMs, launches: [{activity, timeMs}] } }
  const appStats = {};
  let totalLaunches = 0;

  for (const line of lines) {
    const record = extractLaunchRecord(line);
    if (!record) continue;

    totalLaunches++;

    if (!appStats[record.packageName]) {
      appStats[record.packageName] = {
        count: 0,
        totalTimeMs: 0,
        launches: [],
      };
    }

    const stat = appStats[record.packageName];
    stat.count++;
    stat.totalTimeMs += record.timeMs;
    stat.launches.push({
      activity: record.activityName,
      timeMs: record.timeMs,
      timeStr: record.timeStr,
    });
  }

  if (totalLaunches === 0) {
    console.log('未找到任何 Activity 启动记录。');
    console.log('请确认日志文件包含 ActivityManager/ActivityTaskManager 的 Displayed 行。');
    process.exit(0);
  }

  // 按启动次数降序排序
  const sortedApps = Object.entries(appStats)
    .map(([pkg, stat]) => ({
      packageName: pkg,
      count: stat.count,
      avgTimeMs: Math.round(stat.totalTimeMs / stat.count),
      totalTimeMs: stat.totalTimeMs,
      launches: stat.launches,
    }))
    .sort((a, b) => b.count - a.count);

  // 输出 Top 10 活跃应用
  const top10 = sortedApps.slice(0, 10);

  console.log('='.repeat(80));
  console.log(`  Activity 启动记录 Top 10 活跃应用 (共 ${totalLaunches} 次启动, ${sortedApps.length} 个应用)`);
  console.log('='.repeat(80));
  console.log('');

  // 表头
  const header = [
    '排名'.padEnd(6),
    '包名'.padEnd(40),
    '启动次数'.padEnd(10),
    '平均耗时'.padEnd(12),
    '总耗时'.padEnd(12),
  ].join('│ ');
  console.log(header);
  console.log('-'.repeat(80));

  top10.forEach((app, idx) => {
    const rank = String(idx + 1).padEnd(6);
    const pkg = app.packageName.padEnd(40);
    const count = String(app.count).padEnd(10);
    const avg = formatTime(app.avgTimeMs).padEnd(12);
    const total = formatTime(app.totalTimeMs).padEnd(12);

    console.log(`${rank}│ ${pkg}│ ${count}│ ${avg}│ ${total}`);
  });

  // 输出每个 Top 10 应用的详细 Activity 启动信息
  console.log('\n' + '='.repeat(80));
  console.log('  Top 10 应用 Activity 启动详情');
  console.log('='.repeat(80));

  top10.forEach((app, idx) => {
    console.log(`\n[${ idx + 1}] ${app.packageName} (${app.count} 次启动, 平均 ${formatTime(app.avgTimeMs)})`);
    console.log('-'.repeat(60));

    // 按 Activity 分组统计
    const activityMap = {};
    app.launches.forEach((l) => {
      if (!activityMap[l.activity]) {
        activityMap[l.activity] = { count: 0, totalTimeMs: 0 };
      }
      activityMap[l.activity].count++;
      activityMap[l.activity].totalTimeMs += l.timeMs;
    });

    const activities = Object.entries(activityMap)
      .map(([name, s]) => ({
        name,
        count: s.count,
        avgMs: Math.round(s.totalTimeMs / s.count),
      }))
      .sort((a, b) => b.count - a.count);

    activities.forEach((act) => {
      const shortName = act.name.length > 50 ? '...' + act.name.slice(-47) : act.name;
      console.log(`    ${shortName.padEnd(55)} ${String(act.count).padStart(4)} 次  平均 ${formatTime(act.avgMs)}`);
    });
  });

  // 输出总体统计
  const globalTotalTime = sortedApps.reduce((sum, a) => sum + a.totalTimeMs, 0);
  const globalAvgTime = Math.round(globalTotalTime / totalLaunches);

  console.log('\n' + '='.repeat(80));
  console.log('  总体统计');
  console.log('='.repeat(80));
  console.log(`  总启动次数: ${totalLaunches}`);
  console.log(`  应用数量:   ${sortedApps.length}`);
  console.log(`  总启动耗时: ${formatTime(globalTotalTime)}`);
  console.log(`  全局平均耗时: ${formatTime(globalAvgTime)}`);
  console.log('');
}

/**
 * 将毫秒数格式化为可读时间字符串
 * @param {number} ms - 毫秒数
 * @returns {string} 格式化后的时间字符串
 */
function formatTime(ms) {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) {
    const s = Math.floor(ms / 1000);
    const remainder = ms % 1000;
    return remainder > 0 ? `${s}s${remainder}ms` : `${s}s`;
  }
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return s > 0 ? `${m}m${s}s` : `${m}m`;
}

main();
