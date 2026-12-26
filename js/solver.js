/*
 * 无猜扫雷引擎
 * ------------
 * 负责两件事：
 * 1. 生成任意点击位置都「纯逻辑可解」的雷区（no-guess）。
 * 2. 用约束求解器模拟人类推理，验证雷区确实不需要猜测。
 *
 * 推理强度：
 *   - 基础单格规则（数字 = 周围雷数）
 *   - 约束子集规则（A ⊆ B，差值可直接判定）
 *   - 全局剩余雷数规则
 *   - 局部连通分量精确枚举（在所有满足约束的布雷方案中，
 *     若某格恒为雷 / 恒为安全，则该格可被逻辑确定）
 */
(function (global) {
  'use strict';

  const adjacencyCache = new Map();

  function getAdjacency(rows, cols) {
    const key = rows + 'x' + cols;
    let cached = adjacencyCache.get(key);
    if (cached) return cached;

    const n = rows * cols;
    const lists = new Array(n);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const list = [];
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nr = r + dr;
            const nc = c + dc;
            if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
              list.push(nr * cols + nc);
            }
          }
        }
        lists[idx] = Int32Array.from(list);
      }
    }

    cached = { rows, cols, lists };
    adjacencyCache.set(key, cached);
    return cached;
  }

  function computeNumbers(rows, cols, mine, adjacency) {
    const n = rows * cols;
    const numbers = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (mine[i]) {
        numbers[i] = 9;
        continue;
      }
      const nb = adjacency.lists[i];
      let count = 0;
      for (let k = 0; k < nb.length; k++) {
        if (mine[nb[k]]) count++;
      }
      numbers[i] = count;
    }
    return numbers;
  }

  function inSafeZone(rows, cols, index, firstIndex) {
    const r = (index / cols) | 0;
    const c = index % cols;
    const fr = (firstIndex / cols) | 0;
    const fc = firstIndex % cols;
    return Math.abs(r - fr) <= 1 && Math.abs(c - fc) <= 1;
  }

  /**
   * 求解器：从一次首点开始，仅使用逻辑规则尝试通关。
   */
  class Solver {
    constructor(rows, cols, mine, numbers, totalMines, adjacency) {
      this.rows = rows;
      this.cols = cols;
      this.n = rows * cols;
      this.mine = mine;
      this.numbers = numbers;
      this.totalMines = totalMines;
      this.adjacency = adjacency || getAdjacency(rows, cols);
      this.revealed = new Uint8Array(this.n);
      this.flagged = new Uint8Array(this.n);
      this.revealedSafe = 0;
      this.flaggedCount = 0;
      this.totalSafe = this.n - totalMines;
      this.contradiction = false;
      this.rulesUsed = { basic: 0, subset: 0, exact: 0 };
    }

    reveal(start) {
      if (this.mine[start]) return false;
      if (this.revealed[start] || this.flagged[start]) return true;

      const stack = [start];
      while (stack.length) {
        const idx = stack.pop();
        if (this.revealed[idx]) continue;
        if (this.mine[idx]) return false;
        this.revealed[idx] = 1;
        this.revealedSafe++;
        if (this.numbers[idx] === 0) {
          const nb = this.adjacency.lists[idx];
          for (let k = 0; k < nb.length; k++) {
            const next = nb[k];
            if (this.revealed[next] || this.flagged[next]) continue;
            if (this.mine[next]) return false;
            stack.push(next);
          }
        }
      }
      return true;
    }

    buildConstraints() {
      const constraints = [];
      const numbers = this.numbers;
      const revealed = this.revealed;
      const flagged = this.flagged;
      const mine = this.mine;

      for (let i = 0; i < this.n; i++) {
        if (!revealed[i] || mine[i]) continue;
        const value = numbers[i];
        if (value === 0) continue;

        const nb = this.adjacency.lists[i];
        const cells = [];
        let flags = 0;
        for (let k = 0; k < nb.length; k++) {
          const cell = nb[k];
          if (flagged[cell]) flags++;
          else if (!revealed[cell]) cells.push(cell);
        }
        if (cells.length === 0) {
          if (value !== flags) this.contradiction = true;
          continue;
        }
        const target = value - flags;
        if (target < 0 || target > cells.length) {
          this.contradiction = true;
          return [];
        }
        constraints.push({ cells, target });
      }
      return constraints;
    }

    applySafe(cells) {
      let changed = false;
      for (let k = 0; k < cells.length; k++) {
        const idx = cells[k];
        if (this.flagged[idx]) {
          this.contradiction = true;
          return true;
        }
        if (!this.revealed[idx]) {
          changed = true;
          if (!this.reveal(idx)) {
            this.contradiction = true;
            return true;
          }
        }
      }
      return changed;
    }

    applyMines(cells) {
      let changed = false;
      for (let k = 0; k < cells.length; k++) {
        const idx = cells[k];
        if (this.revealed[idx]) {
          this.contradiction = true;
          return true;
        }
        if (!this.flagged[idx]) {
          this.flagged[idx] = 1;
          this.flaggedCount++;
          changed = true;
        }
      }
      return changed;
    }

    isSubset(a, b) {
      let i = 0;
      let j = 0;
      while (i < a.length) {
        while (j < b.length && b[j] < a[i]) j++;
        if (j >= b.length || b[j] !== a[i]) return false;
        i++;
      }
      return true;
    }

    propagate() {
      const constraints = this.buildConstraints();
      if (this.contradiction) return true;

      let changed = false;
      let safe = [];
      let mines = [];

      // 1) 基础规则
      for (let i = 0; i < constraints.length; i++) {
        const c = constraints[i];
        if (c.target === 0) {
          this.rulesUsed.basic++;
          safe.push.apply(safe, c.cells);
        } else if (c.target === c.cells.length) {
          this.rulesUsed.basic++;
          mines.push.apply(mines, c.cells);
        }
      }

      // 2) 子集规则（只比较共享格子的约束对）
      const cellMap = new Map();
      for (let i = 0; i < constraints.length; i++) {
        const cells = constraints[i].cells;
        for (let k = 0; k < cells.length; k++) {
          let arr = cellMap.get(cells[k]);
          if (!arr) {
            arr = [];
            cellMap.set(cells[k], arr);
          }
          arr.push(i);
        }
      }

      const checked = new Set();
      for (const arr of cellMap.values()) {
        for (let a = 0; a < arr.length; a++) {
          for (let b = a + 1; b < arr.length; b++) {
            let i = arr[a];
            let j = arr[b];
            if (i > j) {
              const t = i;
              i = j;
              j = t;
            }
            const key = i * constraints.length + j;
            if (checked.has(key)) continue;
            checked.add(key);

            const ca = constraints[i];
            const cb = constraints[j];
            for (let dir = 0; dir < 2; dir++) {
              const small = dir === 0 ? ca : cb;
              const big = dir === 0 ? cb : ca;
              if (small.cells.length > big.cells.length) continue;
              if (!this.isSubset(small.cells, big.cells)) continue;

              const diff = [];
              let si = 0;
              for (let k = 0; k < big.cells.length; k++) {
                if (si < small.cells.length && big.cells[k] === small.cells[si]) si++;
                else diff.push(big.cells[k]);
              }
              const diffMines = big.target - small.target;
              if (diffMines < 0 || diffMines > diff.length) {
                this.contradiction = true;
                return true;
              }
              if (diff.length === 0) continue;
              if (diffMines === 0) {
                this.rulesUsed.subset++;
                safe.push.apply(safe, diff);
              } else if (diffMines === diff.length) {
                this.rulesUsed.subset++;
                mines.push.apply(mines, diff);
              }
              break;
            }
          }
        }
      }

      // 3) 全局剩余雷数
      const remainingMines = this.totalMines - this.flaggedCount;
      let unknown = 0;
      for (let i = 0; i < this.n; i++) {
        if (!this.revealed[i] && !this.flagged[i]) unknown++;
      }
      if (remainingMines === 0) {
        const rest = [];
        for (let i = 0; i < this.n; i++) {
          if (!this.revealed[i] && !this.flagged[i]) rest.push(i);
        }
        safe.push.apply(safe, rest);
      } else if (remainingMines === unknown) {
        const rest = [];
        for (let i = 0; i < this.n; i++) {
          if (!this.revealed[i] && !this.flagged[i]) rest.push(i);
        }
        mines.push.apply(mines, rest);
      }

      if (mines.length) {
        if (this.applyMines(mines)) changed = true;
        if (this.contradiction) return true;
      }
      if (safe.length) {
        if (this.applySafe(safe)) changed = true;
      }
      return changed;
    }

    /**
     * 对每个约束连通分量做精确枚举，找出所有方案中恒定的格子。
     */
    exactDeduce() {
      const constraints = this.buildConstraints();
      if (this.contradiction || constraints.length === 0) return false;

      const cellIds = new Map();
      const compactCells = [];
      for (let i = 0; i < constraints.length; i++) {
        const cells = constraints[i].cells;
        for (let k = 0; k < cells.length; k++) {
          const cell = cells[k];
          if (!cellIds.has(cell)) {
            cellIds.set(cell, compactCells.length);
            compactCells.push(cell);
          }
        }
      }
      if (compactCells.length === 0) return false;
      if (compactCells.length > 260) return false;

      // 并查集，把共享未知格子的约束合并成连通分量
      const parent = new Int32Array(compactCells.length);
      for (let i = 0; i < parent.length; i++) parent[i] = i;

      const find = (x) => {
        let root = x;
        while (parent[root] !== root) root = parent[root];
        while (parent[x] !== root) {
          const next = parent[x];
          parent[x] = root;
          x = next;
        }
        return root;
      };
      const union = (a, b) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent[rb] = ra;
      };

      const localConstraints = [];
      for (let i = 0; i < constraints.length; i++) {
        const c = constraints[i];
        const ids = [];
        for (let k = 0; k < c.cells.length; k++) {
          ids.push(cellIds.get(c.cells[k]));
        }
        for (let k = 1; k < ids.length; k++) union(ids[0], ids[k]);
        localConstraints.push({ ids, target: c.target });
      }

      // 按连通分量分组
      const groups = new Map();
      for (let i = 0; i < compactCells.length; i++) {
        const root = find(i);
        let group = groups.get(root);
        if (!group) {
          group = { cells: [], constraints: [] };
          groups.set(root, group);
        }
        group.cells.push(i);
      }
      for (let i = 0; i < localConstraints.length; i++) {
        const c = localConstraints[i];
        const root = find(c.ids[0]);
        groups.get(root).constraints.push(c);
      }

      const safe = [];
      const mines = [];

      for (const group of groups.values()) {
        const result = this.enumerateGroup(group, compactCells);
        if (!result) continue;
        if (result.contradiction) {
          this.contradiction = true;
          return true;
        }
        if (!result) continue;
        for (let i = 0; i < result.safe.length; i++) {
          safe.push(compactCells[result.safe[i]]);
        }
        for (let i = 0; i < result.mines.length; i++) {
          mines.push(compactCells[result.mines[i]]);
        }
      }

      if (safe.length === 0 && mines.length === 0) return false;
      this.rulesUsed.exact++;

      let changed = false;
      if (mines.length) {
        if (this.applyMines(mines)) changed = true;
        if (this.contradiction) return true;
      }
      if (safe.length) {
        if (this.applySafe(safe)) changed = true;
      }
      return changed;
    }

    enumerateGroup(group, compactCells) {
      const cells = group.cells;
      const k = cells.length;
      if (k === 0) return null;
      if (k > 26) return null;

      const indexOf = new Int32Array(compactCells.length).fill(-1);
      for (let i = 0; i < k; i++) indexOf[cells[i]] = i;
      const cons = group.constraints.map((c) => {
        const ids = c.ids.map((id) => indexOf[id]);
        return { ids, target: c.target };
      });
      for (let i = 0; i < k; i++) indexOf[cells[i]] = -1;

      const degree = new Int32Array(k);
      const cellCons = Array.from({ length: k }, () => []);
      for (let ci = 0; ci < cons.length; ci++) {
        const c = cons[ci];
        for (let t = 0; t < c.ids.length; t++) {
          const id = c.ids[t];
          degree[id]++;
          cellCons[id].push(ci);
        }
      }

      const order = Array.from({ length: k }, (_, i) => i).sort((a, b) => degree[b] - degree[a]);
      const assigned = new Int32Array(cons.length);
      const unassigned = new Int32Array(cons.length);
      for (let ci = 0; ci < cons.length; ci++) unassigned[ci] = cons[ci].ids.length;

      const mineFor = new Int32Array(k);
      const value = new Int8Array(k);
      let solutions = 0;
      const maxSolutions = 4000;
      const maxVisits = 160000;
      let visits = 0;
      let overflow = false;

      const dfs = (pos) => {
        if (overflow) return;
        visits++;
        if (visits > maxVisits) {
          overflow = true;
          return;
        }
        if (pos === k) {
          solutions++;
          if (solutions > maxSolutions) {
            overflow = true;
            return;
          }
          for (let i = 0; i < k; i++) {
            if (value[i] === 1) mineFor[i]++;
          }
          return;
        }

        const cell = order[pos];
        const clist = cellCons[cell];

        for (let v = 0; v <= 1; v++) {
          let ok = true;
          for (let t = 0; t < clist.length; t++) {
            const ci = clist[t];
            if (v === 1) assigned[ci]++;
            unassigned[ci]--;
            const target = cons[ci].target;
            if (assigned[ci] > target || assigned[ci] + unassigned[ci] < target) {
              ok = false;
            }
          }

          if (ok) {
            value[cell] = v;
            dfs(pos + 1);
          }

          for (let t = 0; t < clist.length; t++) {
            const ci = clist[t];
            if (v === 1) assigned[ci]--;
            unassigned[ci]++;
          }
          if (overflow) {
            value[cell] = 0;
            return;
          }
        }
        value[cell] = 0;
      };

      dfs(0);

      if (overflow) return null;
      if (solutions === 0) return { contradiction: true };

      const safe = [];
      const mines = [];
      for (let i = 0; i < k; i++) {
        if (mineFor[i] === 0) safe.push(i);
        else if (mineFor[i] === solutions) mines.push(i);
      }
      return { safe, mines, solutions };
    }

    solve() {
      let guard = 0;
      while (this.revealedSafe < this.totalSafe) {
        if (++guard > 4000) return false;
        const changed = this.propagate();
        if (this.contradiction) return false;
        if (changed) continue;
        const exactChanged = this.exactDeduce();
        if (this.contradiction) return false;
        if (!exactChanged) return false;
      }
      return true;
    }

    verify() {
      if (this.contradiction) return false;
      if (this.revealedSafe !== this.totalSafe) return false;
      for (let i = 0; i < this.n; i++) {
        if (this.flagged[i] && !this.mine[i]) return false;
        if (this.revealed[i] && this.mine[i]) return false;
      }
      return true;
    }

    playFrom(start) {
      if (!this.reveal(start)) return false;
      return this.solve() && this.verify();
    }
  }

  /**
   * 生成一次候选雷区；无法无猜通关则返回 null。
   */
  function generateOnce(rows, cols, mines, firstIndex, random) {
    const n = rows * cols;
    const adjacency = getAdjacency(rows, cols);

    let allowedCount = 0;
    for (let i = 0; i < n; i++) {
      if (!inSafeZone(rows, cols, i, firstIndex)) allowedCount++;
    }
    if (mines > allowedCount) return null;

    const allowed = new Int32Array(allowedCount);
    let p = 0;
    for (let i = 0; i < n; i++) {
      if (!inSafeZone(rows, cols, i, firstIndex)) allowed[p++] = i;
    }

    const rng = random || Math.random;
    for (let i = 0; i < mines; i++) {
      const j = i + ((rng() * (allowedCount - i)) | 0);
      const t = allowed[i];
      allowed[i] = allowed[j];
      allowed[j] = t;
    }

    const mine = new Uint8Array(n);
    for (let i = 0; i < mines; i++) mine[allowed[i]] = 1;

    const numbers = computeNumbers(rows, cols, mine, adjacency);
    const solver = new Solver(rows, cols, mine, numbers, mines, adjacency);
    if (!solver.playFrom(firstIndex)) return null;

    return { rows, cols, mines, mine, numbers, solver };
  }

  function verifyBoard(board, firstIndex) {
    const adjacency = getAdjacency(board.rows, board.cols);
    let mineCount = 0;
    for (let i = 0; i < board.mine.length; i++) mineCount += board.mine[i] ? 1 : 0;
    if (mineCount !== board.mines) return false;
    for (let i = 0; i < board.mine.length; i++) {
      if (inSafeZone(board.rows, board.cols, i, firstIndex) && board.mine[i]) return false;
    }
    const solver = new Solver(
      board.rows,
      board.cols,
      board.mine,
      board.numbers,
      board.mines,
      adjacency
    );
    return solver.playFrom(firstIndex) && solver.verify();
  }

  const api = {
    Solver,
    generateOnce,
    verifyBoard,
    getAdjacency,
    computeNumbers,
    inSafeZone,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.NoGuess = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
