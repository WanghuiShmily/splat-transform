// 新建 quad-tree.ts 文件
import { DataTable, TypedArray } from '../data-table';

class Aabb {
    min: number[];
    max: number[];

    constructor(min: number[] = [], max: number[] = []) {
        this.min = min;
        this.max = max;
    }

    largestAxis(): number {
        const { min, max } = this;
        let result = -1;
        let l = -Infinity;
        for (let i = 0; i < 2; ++i) { // 只考虑X和Y轴
            const e = max[i] - min[i];
            if (e > l) {
                l = e;
                result = i;
            }
        }
        return result;
    }

    largestDim(): number {
        const a = this.largestAxis();
        return this.max[a] - this.min[a];
    }

    center(): number[] {
        return [
            (this.min[0] + this.max[0]) / 2,
            (this.min[1] + this.max[1]) / 2,
            (this.min[2] + this.max[2]) / 2
        ];
    }

    fromCentroids(centroids: DataTable, indices: Uint32Array) {
        const { columns } = centroids;
        const { min, max } = this;

        // 初始化
        for (let j = 0; j < 3; j++) {
            min[j] = Infinity;
            max[j] = -Infinity;
        }

        // 计算包围盒
        for (let i = 0; i < indices.length; i++) {
            const idx = indices[i];
            for (let j = 0; j < 3; j++) {
                const data = columns[j].data;
                const v = data[idx];
                min[j] = v < min[j] ? v : min[j];
                max[j] = v > max[j] ? v : max[j];
            }
        }
        return this;
    }
}

interface QuadTreeNode {
    count: number;
    aabb: Aabb;
    indices?: Uint32Array;       // 叶子节点包含索引
    children?: QuadTreeNode[];   // 4个子节点: [nw, ne, sw, se]
}

class QuadTree {
    centroids: DataTable;
    root: QuadTreeNode;

    constructor(centroids: DataTable, maxLeafSize: number = 256) {
        const recurse = (indices: Uint32Array, depth: number = 0): QuadTreeNode => {
            const aabb = new Aabb().fromCentroids(centroids, indices);

            // 终止条件：节点数据量小或达到最大深度
            if (indices.length <= maxLeafSize || depth > 6) {
                return {
                    count: indices.length,
                    aabb,
                    indices
                };
            }

            const center = aabb.center();
            const cx = center[0];
            const cy = center[1];

            // 将点分配到四个象限
            const nw: number[] = []; // 西北: x <= cx, y > cy
            const ne: number[] = []; // 东北: x > cx, y > cy  
            const sw: number[] = []; // 西南: x <= cx, y <= cy
            const se: number[] = []; // 东南: x > cx, y <= cy

            const xData = centroids.columns[0].data;
            const yData = centroids.columns[1].data;

            for (let i = 0; i < indices.length; i++) {
                const idx = indices[i];
                const x = xData[idx];
                const y = yData[idx];

                if (x <= cx) {
                    if (y > cy) nw.push(idx);
                    else sw.push(idx);
                } else {
                    if (y > cy) ne.push(idx);
                    else se.push(idx);
                }
            }

            // 递归构建四叉树
            const children: QuadTreeNode[] = [];
            const quadrants = [nw, ne, sw, se];

            for (const quadrantIndices of quadrants) {
                if (quadrantIndices.length > 0) {
                    children.push(recurse(new Uint32Array(quadrantIndices), depth + 1));
                } else {
                    // 空的子节点
                    children.push({
                        count: 0,
                        aabb: new Aabb([0, 0, 0], [0, 0, 0])
                    });
                }
            }

            return {
                count: indices.length,
                aabb,
                children
            };
        };

        const { numRows } = centroids;
        const indices = new Uint32Array(numRows);
        for (let i = 0; i < numRows; ++i) {
            indices[i] = i;
        }

        this.centroids = centroids;
        this.root = recurse(indices);
    }
}

export { QuadTreeNode, QuadTree, Aabb };
