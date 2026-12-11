# Spec Delta

## MODIFIED Requirements

### Requirement: Bounded and cancellable test work
手动以及进入页面触发的延迟测试 SHALL 使用共同的有界并发、队列和总时限。手动任务 SHALL 允许显式取消；离开 Proxies SHALL 阻止尚未提交的页面自动轮次。已经被控制器接受或在途的组测速 SHALL 可在界面关闭后收敛并查询结果；任何取消 SHALL 保留已完成结果，且不得改变配置或节点选择。

#### Scenario: Cancel batch test
- **WHEN** 用户在批量测速过程中取消
- **THEN** 不再启动剩余请求，终止可取消的在途请求，保留已完成结果与取消状态

#### Scenario: Leave during automatic round
- **WHEN** 用户在页面自动测速尚未提交或已经被控制器接受时离开 Proxies
- **THEN** 尚未提交的轮次不再启动，已接受的组请求按原操作收敛，结果仍归属于发起时的配置版本且不会切换节点

### Requirement: Bounded probes and freshness
公网检测 SHALL 有请求大小、时间、重试和缓存限制；连续请求 SHALL 可复用仍有效的同一配置结果，并明确标注缓存。无观察者且无已接受检测任务时 SHALL 不继续探测公网或测速；页面自动组测速 SHALL 受每次访问一次的边界约束，不演变为后台周期任务。

#### Scenario: No open interface
- **WHEN** 用户关闭所有界面且没有已接受的检测任务
- **THEN** 后台不继续刷新出口 IP 或执行节点测速

#### Scenario: Providers disagree
- **WHEN** 两个出口检测来源返回不同有效 IP
- **THEN** 保留各来源的结果并显示不一致，不凭节点名称或国家标签猜测哪一个一定正确

## ADDED Requirements

### Requirement: Page-entry current-group latency round
每次进入 Proxies 页面时，TUI SHALL 对进入时选中的当前组启动至多一轮自动延迟测试。该轮 SHALL 使用 Mihomo 的正确组测速语义并绑定发起时的配置 ID、generation 和策略组；页面 SHALL 优先在可见卡片或行中更新结果并缓存同组其余结果。停留页面或普通重渲染 SHALL 不周期重复，进入后切换组 SHALL 不隐式启动另一轮。手动测试当前组或重新测试 SHALL 保持独立可用，任何自动结果 SHALL 不触发节点选择。

#### Scenario: Enter Proxies with a selected group
- **WHEN** 用户进入 Proxies 且当前选择的策略组包含可测试节点
- **THEN** 系统为当前组启动一轮有界组测速，可见卡片或行就地显示测试中和终态，同组其余结果可在滚动进入视口时直接展示

#### Scenario: Stay on Proxies
- **WHEN** 页面自动轮次已经完成且用户继续停留在 Proxies
- **THEN** 系统保留带时间和配置版本的结果，不按定时器再次测速，也不因普通重新渲染启动新任务

#### Scenario: Change group after entry
- **WHEN** 用户在页面自动轮次开始后切换到另一个策略组
- **THEN** 新组显示已有缓存或未测试状态，不因浏览动作自动发起第二轮；用户仍可明确执行 Test current group

#### Scenario: Re-enter Proxies
- **WHEN** 用户离开后再次进入 Proxies
- **THEN** 新访问可为当时选中的当前组启动新一轮，旧结果在新结果到达前仍带原时间与新鲜度状态，且不会被当作节点选择指令

#### Scenario: Active profile changes during automatic round
- **WHEN** 页面自动测速执行期间活动配置发生变化
- **THEN** 迟到结果只归档到原配置和 generation，新配置不显示为刚完成相同测速，并停止为旧配置启动尚未开始的页面队列
