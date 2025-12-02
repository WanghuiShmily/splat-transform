import { FileHandle, mkdir, open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { BoundingBox, Mat4, Quat, Vec3 } from 'playcanvas';

import { TypedArray, DataTable } from '../data-table';
import { logger } from '../logger';
import { generateOrdering } from '../ordering';
import { writeSog } from './write-sog.js';
import { Options } from '../types';
// import { BTreeNode, BTree } from '../utils/b-tree';
import { QuadTree, QuadTreeNode } from '../utils/quad-tree';


type Aabb = {
    min: number[],
    max: number[]
};

type MetaLod = {
    file: number;
    offset: number;
    count: number;
};

type MetaNode = {
    bound: Aabb;
    children?: MetaNode[];
    lods?: { [key: number]: MetaLod };
};

type Meta = {
    lodLevels: number,
    filenames: string[];
    tree: MetaNode;
};

const boundUnion = (result: Aabb, a: Aabb, b: Aabb) => {
    const am = a.min;
    const aM = a.max;
    const bm = b.min;
    const bM = b.max;
    const rm = result.min;
    const rM = result.max;

    rm[0] = Math.min(am[0], bm[0]);
    rm[1] = Math.min(am[1], bm[1]);
    rm[2] = Math.min(am[2], bm[2]);
    rM[0] = Math.max(aM[0], bM[0]);
    rM[1] = Math.max(aM[1], bM[1]);
    rM[2] = Math.max(aM[2], bM[2]);
};

const calcBound = (dataTable: DataTable, indices: number[]): Aabb => {
    const x = dataTable.getColumnByName('x').data;
    const y = dataTable.getColumnByName('y').data;
    const z = dataTable.getColumnByName('z').data;
    const rx = dataTable.getColumnByName('rot_1').data;
    const ry = dataTable.getColumnByName('rot_2').data;
    const rz = dataTable.getColumnByName('rot_3').data;
    const rw = dataTable.getColumnByName('rot_0').data;
    const sx = dataTable.getColumnByName('scale_0').data;
    const sy = dataTable.getColumnByName('scale_1').data;
    const sz = dataTable.getColumnByName('scale_2').data;

    const p = new Vec3();
    const r = new Quat();
    const s = new Vec3();
    const mat4 = new Mat4();

    const a = new BoundingBox();
    const b = new BoundingBox();

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];

    a.center.set(0, 0, 0);

    for (const index of indices) {
        p.set(x[index], y[index], z[index]);
        r.set(rx[index], ry[index], rz[index], rw[index]).normalize();
        s.set(Math.exp(sx[index]), Math.exp(sy[index]), Math.exp(sz[index]));
        mat4.setTRS(p, r, Vec3.ONE);

        a.halfExtents.set(s.x, s.y, s.z);
        b.setFromTransformedAabb(a, mat4);

        const m = b.getMin();
        const M = b.getMax();

        if (!isFinite(m.x) || !isFinite(m.y) || !isFinite(m.z) || !isFinite(M.x) || !isFinite(M.y) || !isFinite(M.z)) {
            logger.warn('Skipping invalid bounding box:', { m, M, index });
            continue;
        }

        min[0] = Math.min(min[0], m.x);
        min[1] = Math.min(min[1], m.y);
        min[2] = Math.min(min[2], m.z);
        max[0] = Math.max(max[0], M.x);
        max[1] = Math.max(max[1], M.y);
        max[2] = Math.max(max[2], M.z);
    }

    return { min, max };
};

// const binIndices = (parent: BTreeNode, lod: TypedArray) => {
//     const result = new Map<number, number[]>();

//     // we've reached a leaf node, gather indices
//     const recurse = (node: BTreeNode) => {
//         if (node.indices) {

//             for (let i = 0; i < node.indices.length; ++i) {
//                 const v = node.indices[i];
//                 const lodValue = lod[v];

//                 if (!result.has(lodValue)) {
//                     result.set(lodValue, [v]);
//                 } else {
//                     result.get(lodValue).push(v);
//                 }
//             }
//         } else {
//             if (node.left) {
//                 recurse(node.left);
//             }
//             if (node.right) {
//                 recurse(node.right);
//             }
//         }
//     };

//     recurse(parent);

//     return result;
// };
const binIndices = (parent: QuadTreeNode, lod: TypedArray) => {
    const result = new Map<number, number[]>();

    // 递归遍历四叉树
    const recurse = (node: QuadTreeNode) => {
        if (node.indices) {
            // 叶子节点：收集索引
            for (let i = 0; i < node.indices.length; ++i) {
                const v = node.indices[i];
                const lodValue = lod[v];

                if (!result.has(lodValue)) {
                    result.set(lodValue, [v]);
                } else {
                    result.get(lodValue).push(v);
                }
            }
        } else if (node.children) {
            // 内部节点：递归遍历所有子节点
            for (const child of node.children) {
                if (child && child.count > 0) {
                    recurse(child);
                }
            }
        }
    };

    recurse(parent);
    return result;
};

const writeLod = async (fileHandle: FileHandle, dataTable: DataTable, outputFilename: string, options: Options) => {
    // ensure top-level output folder exists
    // await mkdir(dirname(outputFilename), { recursive: true });

    // // construct a kd-tree based on centroids from all lods
    // const centroidsTable = new DataTable([
    //     dataTable.getColumnByName('x'),
    //     dataTable.getColumnByName('y'),
    //     dataTable.getColumnByName('z')
    // ]);

    // const bTree = new BTree(centroidsTable);

    // // approximate number of gaussians we'll place into file units
    // const binSize = options.lodChunkCount * 1024;
    // const binDim = options.lodChunkExtent;

    // // map of lod -> fileBin[]
    // // fileBin: number[][]
    // const lodFiles: Map<number, number[][][]> = new Map();
    // const lodColumn = dataTable.getColumnByName('lod').data;
    // const filenames: string[] = [];
    // let lodLevels = 0;

    // const build = (node: BTreeNode): MetaNode => {
    //     if (!node.indices && (node.count > binSize || (node.aabb && node.aabb.largestDim() > binDim))) {
    //         const children = [
    //             build(node.left),
    //             build(node.right)
    //         ];

    //         const bound = {
    //             min: [0, 0, 0],
    //             max: [0, 0, 0]
    //         };
    //         boundUnion(bound, children[0].bound, children[1].bound);

    //         return { bound, children };
    //     }

    //     const lods: { [key: number]: MetaLod } = { };
    //     const bins = binIndices(node, lodColumn);

    //     // for (const [lodValue, indices] of bins) {
    //     //     if (!lodFiles.has(lodValue)) {
    //     //         lodFiles.set(lodValue, [[]]);
    //     //     }
    //     //     const fileList = lodFiles.get(lodValue);
    //     //     const fileIndex = fileList.length - 1;
    //     //     const lastFile = fileList[fileIndex];
    //     //     const fileSize = lastFile.reduce((acc, curr) => acc + curr.length, 0);

    //     //     const filename = `${lodValue}_${fileIndex}/meta.json`;
    //     //     if (filenames.indexOf(filename) === -1) {
    //     //         filenames.push(filename);
    //     //     }

    //     //     lods[lodValue] = {
    //     //         file: filenames.indexOf(filename),
    //     //         offset: fileSize,
    //     //         count: indices.length
    //     //     };

    //     //     lastFile.push(indices);

    //     //     if (fileSize + indices.length > binSize) {
    //     //         fileList.push([]);
    //     //     }

    //     //     lodLevels = Math.max(lodLevels, lodValue + 1);
    //     // }

    //      const totalLodLevels = Math.max(...Array.from(bins.keys())) + 1;

    //     // 然后使用上面的累积逻辑
    //     for (let cumulativeLod = 0; cumulativeLod < totalLodLevels; cumulativeLod++) {
    //         const accumulatedIndices: number[] = [];
    //         for (let baseLod = cumulativeLod; baseLod < totalLodLevels; baseLod++) {
    //             if (bins.has(baseLod)) {
    //                 accumulatedIndices.push(...bins.get(baseLod));
    //             }
    //         }

    //         if (accumulatedIndices.length > 0) {
    //             if (!lodFiles.has(cumulativeLod)) {
    //                 lodFiles.set(cumulativeLod, [[]]);
    //             }
    //             const fileList = lodFiles.get(cumulativeLod);
    //             const fileIndex = fileList.length - 1;
    //             const lastFile = fileList[fileIndex];
    //             const fileSize = lastFile.reduce((acc, curr) => acc + curr.length, 0);

    //             const filename = `${cumulativeLod}_${fileIndex}/meta.json`;
    //             if (filenames.indexOf(filename) === -1) {
    //                 filenames.push(filename);
    //             }

    //             lods[cumulativeLod] = {
    //                 file: filenames.indexOf(filename),
    //                 offset: fileSize,
    //                 count: accumulatedIndices.length
    //             };

    //             lastFile.push(accumulatedIndices);

    //             if (fileSize + accumulatedIndices.length > binSize) {
    //                 fileList.push([]);
    //             }

    //             lodLevels = Math.max(lodLevels, cumulativeLod + 1);
    //         }

    //         if (accumulatedIndices.length > 0) {
    //             if (!lodFiles.has(cumulativeLod)) {
    //                 lodFiles.set(cumulativeLod, [[]]);
    //             }
    //             const fileList = lodFiles.get(cumulativeLod);
    //             const fileIndex = fileList.length - 1;
    //             const lastFile = fileList[fileIndex];
    //             const fileSize = lastFile.reduce((acc, curr) => acc + curr.length, 0);

    //             const filename = `${cumulativeLod}_${fileIndex}/meta.json`;
    //             if (filenames.indexOf(filename) === -1) {
    //                 filenames.push(filename);
    //             }

    //             lods[cumulativeLod] = {
    //                 file: filenames.indexOf(filename),
    //                 offset: fileSize,
    //                 count: accumulatedIndices.length
    //             };

    //             lastFile.push(accumulatedIndices);

    //             if (fileSize + accumulatedIndices.length > binSize) {
    //                 fileList.push([]);
    //             }

    //             lodLevels = Math.max(lodLevels, cumulativeLod + 1);
    //         }
    //     }

    //     // combine indices from all lods so we can calcuate bound over them
    //     const allIndices: number[] = Array.from(bins.values()).flat();

    //     const bound = calcBound(dataTable, allIndices);

    //     return { bound, lods };
    // };

    // const tree = build(bTree.root);
    // const meta: Meta = {
    //     lodLevels,
    //     filenames,
    //     tree
    // };
    await mkdir(dirname(outputFilename), { recursive: true });

    // 构造质心表（只需要x,y,z）
    const centroidsTable = new DataTable([
        dataTable.getColumnByName('x'),
        dataTable.getColumnByName('y'),
        dataTable.getColumnByName('z')
    ]);

    // 使用四叉树替代二叉树
    const quadTree = new QuadTree(centroidsTable);

    const binSize = options.lodChunkCount * 1024;
    const binDim = options.lodChunkExtent;

    const lodFiles: Map<number, number[][][]> = new Map();
    const lodColumn = dataTable.getColumnByName('lod').data;
    const filenames: string[] = [];
    let lodLevels = 0;

    // 修改build函数以处理四叉树节点
    const build = (node: QuadTreeNode): MetaNode => {
        // 终止条件：节点数据量小或包围盒尺寸小
        const shouldSubdivide = node.children ||
            (node.count > binSize || (node.aabb && node.aabb.largestDim() > binDim));

        if (shouldSubdivide && node.children) {
            // 内部节点：递归处理所有非空子节点
            const children: MetaNode[] = [];
            for (const child of node.children) {
                if (child && child.count > 0) {
                    children.push(build(child));
                }
            }

            // 计算合并的包围盒
            const bound = {
                min: [Infinity, Infinity, Infinity],
                max: [-Infinity, -Infinity, -Infinity]
            };

            for (const child of children) {
                boundUnion(bound, bound, child.bound);
            }

            return { bound, children };
        }

        // 叶子节点：处理LOD数据
        const lods: { [key: number]: MetaLod } = {};
        const bins = binIndices(node, lodColumn);

        const totalLodLevels = Math.max(...Array.from(bins.keys())) + 1;

        // 累积式LOD处理（保持不变）
        for (let cumulativeLod = 0; cumulativeLod < totalLodLevels; cumulativeLod++) {
            const accumulatedIndices: number[] = [];
            for (let baseLod = cumulativeLod; baseLod < totalLodLevels; baseLod++) {
                if (bins.has(baseLod)) {
                    accumulatedIndices.push(...bins.get(baseLod));
                }
            }

            if (accumulatedIndices.length > 0) {
                if (!lodFiles.has(cumulativeLod)) {
                    lodFiles.set(cumulativeLod, [[]]);
                }
                const fileList = lodFiles.get(cumulativeLod);
                const fileIndex = fileList.length - 1;
                const lastFile = fileList[fileIndex];
                const fileSize = lastFile.reduce((acc, curr) => acc + curr.length, 0);

                const filename = `${cumulativeLod}_${fileIndex}/meta.json`;
                if (filenames.indexOf(filename) === -1) {
                    filenames.push(filename);
                }

                lods[cumulativeLod] = {
                    file: filenames.indexOf(filename),
                    offset: fileSize,
                    count: accumulatedIndices.length
                };

                lastFile.push(accumulatedIndices);

                if (fileSize + accumulatedIndices.length > binSize) {
                    fileList.push([]);
                }

                lodLevels = Math.max(lodLevels, cumulativeLod + 1);
            }
        }

        // 计算该节点的总包围盒
        const allIndices: number[] = Array.from(bins.values()).flat();
        const bound = calcBound(dataTable, allIndices);

        return { bound, lods };
    };

    const tree = build(quadTree.root);

    const meta: Meta = {
        lodLevels,
        filenames,
        tree
    };

    // write the meta file with float precision quantization (approx. 32-bit float => ~7 significant digits)
    const replacer = (_key: string, value: any) => {
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) return value;
            return Number.isInteger(value) ? value : +value.toPrecision(7);
        }
        return value;
    };
    await fileHandle.write((new TextEncoder()).encode(JSON.stringify(meta, replacer)));

    // write file units
    for (const [lodValue, fileUnits] of lodFiles) {
        for (let i = 0; i < fileUnits.length; ++i) {
            const fileUnit = fileUnits[i];

            if (fileUnit.length === 0) {
                continue;
            }

            // ensure output folder exists before any files are written
            const pathname = resolve(dirname(outputFilename), `${lodValue}_${i}/meta.json`);
            await mkdir(dirname(pathname), { recursive: true });

            // generate an ordering for each subunit and append it to the unit's indices
            const totalIndices = fileUnit.reduce((acc, curr) => acc + curr.length, 0);
            const indices = new Uint32Array(totalIndices);
            for (let j = 0, offset = 0; j < fileUnit.length; ++j) {
                indices.set(fileUnit[j], offset);
                generateOrdering(dataTable, indices.subarray(offset, offset + fileUnit[j].length));
                offset += fileUnit[j].length;
            }

            // construct a new table from the ordered data
            const unitDataTable = dataTable.permuteRows(indices);

            // reset indices since we've generated ordering on the individual subunits
            for (let j = 0; j < indices.length; ++j) {
                indices[j] = j;
            }

            // write file unit to sog
            const outputFile = await open(pathname, 'w');

            logger.info(`writing ${pathname}...`);

            await writeSog(outputFile, unitDataTable, pathname, options, indices);

            await outputFile.close();
        }
    }
};

export { writeLod };
