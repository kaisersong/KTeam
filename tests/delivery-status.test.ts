import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reconcileDeliveryStatus} from '../src/protocol/delivery-status.js';

test('group delivery status uses the same uncertainty as its evidence',()=>{
 const report='| 当前状态 | **已构建、未安装，验收未开始** |\n| 已核实 | 清单确认已构建，安装和验收均未核实。 |';
 assert.equal(reconcileDeliveryStatus(report),report.replace('未安装，验收未开始','安装未核实，验收未核实'));
});

test('verified failures and previous quotes are preserved',()=>{
 const verified='| 当前状态 | 未安装，验收未开始 |\n| 已核实 | 测试机本次安装失败。 |';
 assert.equal(reconcileDeliveryStatus(verified),verified);
 const partial='> 旧答复：未安装\n| 当前状态 | 未安装，验收未开始 |\n| 已核实 | 安装状态未核实。 |';
 assert.equal(reconcileDeliveryStatus(partial),partial.replace('| 未安装，','| 安装未核实，'));
});

test('a horizontal status table reconciles each release independently and preserves historical quotes',()=>{
 const report='| 当前状态 | 已核实 | 下一步 |\n|---|---|---|\n| **已构建、安装未核实、验收未开始**（旧答复为“未安装”） | 安装段“未核实”；验收段“未核实” | 补回执 |\n| 未安装，验收未开始 | 部署工具已确认未安装 | 修构建 |';
 assert.equal(reconcileDeliveryStatus(report),report.replace('验收未开始**','验收未核实**'));
});
