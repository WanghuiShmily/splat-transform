import { Quat, Vec3 } from 'playcanvas';

import { Column, DataTable } from './data-table';
import { transform } from './transform';

type Translate = {
    kind: 'translate';
    value: Vec3;
};

type Rotate = {
    kind: 'rotate';
    value: Vec3;        // euler angles in degrees
};

type Scale = {
    kind: 'scale';
    value: number;
};

type FilterNaN = {
    kind: 'filterNaN';
};

type FilterByValue = {
    kind: 'filterByValue';
    columnName: string;
    comparator: 'lt' | 'lte' | 'gt' | 'gte' | 'eq' | 'neq';
    value: number;
};

type FilterBands = {
    kind: 'filterBands';
    value: 0 | 1 | 2 | 3;
};

type FilterBox = {
    kind: 'filterBox';
    min: Vec3;
    max: Vec3;
};

type FilterSphere = {
    kind: 'filterSphere';
    center: Vec3;
    radius: number;
};

type Param = {
    kind: 'param';
    name: string;
    value: string;
};

type Lod = {
    kind: 'lod';
    value: number;
};

type ProcessAction = Translate | Rotate | Scale | FilterNaN | FilterByValue | FilterBands | FilterBox | FilterSphere | Param | Lod;

const shNames = new Array(45).fill('').map((_, i) => `f_rest_${i}`);

const filter = (dataTable: DataTable, predicate: (row: any, rowIndex: number) => boolean): DataTable => {
    const indices = new Uint32Array(dataTable.numRows);
    let index = 0;
    const row = {};

    for (let i = 0; i < dataTable.numRows; i++) {
        dataTable.getRow(i, row);

        if (predicate(row, i)) {
            indices[index++] = i;
        }
    }

    return dataTable.permuteRows(indices.subarray(0, index));
};

// process a data table with standard options
const processDataTable = (dataTable: DataTable, processActions: ProcessAction[]) => {
    let result = dataTable;

    function shuffleArray<T>(array: T[]) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
    }

    for (let i = 0; i < processActions.length; i++) {
        const processAction = processActions[i];

        switch (processAction.kind) {
            case 'translate':
                transform(result, processAction.value, Quat.IDENTITY, 1);
                break;
            case 'rotate':
                transform(result, Vec3.ZERO, new Quat().setFromEulerAngles(
                    processAction.value.x,
                    processAction.value.y,
                    processAction.value.z
                ), 1);
                break;
            case 'scale':
                transform(result, Vec3.ZERO, Quat.IDENTITY, processAction.value);
                break;
            case 'filterNaN': {
                const infOk = new Set(['opacity']);
                const negInfOk = new Set(['scale_0', 'scale_1', 'scale_2']);
                const columnNames = dataTable.columnNames;

                const predicate = (row: any, rowIndex: number) => {
                    for (const key of columnNames) {
                        const value = row[key];
                        if (!isFinite(value)) {
                            if (value === -Infinity && (infOk.has(key) || negInfOk.has(key))) continue;
                            if (value === Infinity && infOk.has(key)) continue;
                            return false;
                        }
                    }
                    return true;
                };
                result = filter(result, predicate);
                break;
            }
            case 'filterByValue': {
                const { columnName, comparator, value } = processAction;
                const Predicates = {
                    'lt': (row: any, rowIndex: number) => row[columnName] < value,
                    'lte': (row: any, rowIndex: number) => row[columnName] <= value,
                    'gt': (row: any, rowIndex: number) => row[columnName] > value,
                    'gte': (row: any, rowIndex: number) => row[columnName] >= value,
                    'eq': (row: any, rowIndex: number) => row[columnName] === value,
                    'neq': (row: any, rowIndex: number) => row[columnName] !== value
                };
                const predicate = Predicates[comparator] ?? ((row: any, rowIndex: number) => true);
                result = filter(result, predicate);
                break;
            }
            case 'filterBands': {
                const inputBands = { '9': 1, '24': 2, '-1': 3 }[shNames.findIndex(v => !dataTable.hasColumn(v))] ?? 0;
                const outputBands = processAction.value;

                if (outputBands < inputBands) {
                    const inputCoeffs = [0, 3, 8, 15][inputBands];
                    const outputCoeffs = [0, 3, 8, 15][outputBands];

                    const map: any = {};
                    for (let i = 0; i < inputCoeffs; ++i) {
                        for (let j = 0; j < 3; ++j) {
                            const inputName = `f_rest_${i + j * inputCoeffs}`;
                            map[inputName] = i < outputCoeffs ? `f_rest_${i + j * outputCoeffs}` : null;
                        }
                    }

                    result = new DataTable(result.columns.map((column) => {
                        if (map.hasOwnProperty(column.name)) {
                            const name = map[column.name];
                            return name ? new Column(name, column.data) : null;
                        }
                        return column;

                    }).filter(c => c !== null));
                }
                break;
            }
            case 'filterBox': {
                const { min, max } = processAction;
                const predicate = (row: any, rowIndex: number) => {
                    const { x, y, z } = row;
                    return x >= min.x && x <= max.x && y >= min.y && y <= max.y && z >= min.z && z <= max.z;
                };
                result = filter(result, predicate);
                break;
            }
            case 'filterSphere': {
                const { center, radius } = processAction;
                const radiusSq = radius * radius;
                const predicate = (row: any, rowIndex: number) => {
                    const { x, y, z } = row;
                    return (x - center.x) ** 2 + (y - center.y) ** 2 + (z - center.z) ** 2 < radiusSq;
                };
                result = filter(result, predicate);
                break;
            }
            case 'param': {
                // skip params
                break;
            }
            case 'lod': {
                if (!result.getColumnByName('lod')) {
                    result.addColumn(new Column('lod', new Float32Array(result.numRows)));
                }

                if (result.numRows > 10000000) {
                    const levelNumArray = new Array<number>(10).fill(0);
                    const scaleX = dataTable.getColumnByName('scale_0').data;
                    const lodData = result.getColumnByName('lod').data;
                    for (let i = 0; i < result.numRows; i++) {
                        const scale = Math.exp(scaleX[i]);
                        if (scale < 0.1) {
                            lodData[i] = 0; // 小物体为高LOD
                            levelNumArray[0]++;
                        } else if (scale < 1) {
                            lodData[i] = 1;
                            levelNumArray[1]++;
                        } else {
                            lodData[i] = 2; // 大物体为低LOD
                            levelNumArray[2]++;
                        }
                        // lodData[i] = 0;
                    }

                    if (levelNumArray[2] < levelNumArray[1] / 4) {
                        const rootPow = result.numRows / 2000000;
                        const rootLevel = Math.trunc(Math.log(rootPow) / Math.log(2)) - 1;

                        const expectedCounts = new Array(rootLevel + 1).fill(0);
                        expectedCounts[0] = levelNumArray[0]; // LOD 0保持原数量
                        expectedCounts[1] = levelNumArray[1]; // LOD 1保持原数量

                        let currentCount = levelNumArray[0];
                        for (let level = 1; level <= rootLevel; level++) {
                            currentCount = Math.floor(currentCount / 2);
                            expectedCounts[level] = currentCount;
                        }

                        if (expectedCounts[0] > result.numRows * 0.5) {
                            const lod1Indices = [];
                            for (let i = 0; i < result.numRows; i++) {
                                if (lodData[i] === 0) {
                                    lod1Indices.push(i);
                                }
                            }

                            shuffleArray(lod1Indices);
                            for (let j = 0; j < lod1Indices.length && expectedCounts[0] > result.numRows * 0.5; j++) {
                                const idx = lod1Indices[j];
                                lodData[idx] = 1;
                                expectedCounts[0]--;
                                levelNumArray[0]--;
                                levelNumArray[1]++;
                            }

                        }

                        const lod1Indices = [];
                        for (let i = 0; i < result.numRows; i++) {
                            if (lodData[i] === 1) {
                                lod1Indices.push(i);
                            } else if (lodData[i] === 2) {
                                lodData[i] = rootLevel;
                            }
                        }

                        shuffleArray(lod1Indices);

                        let currentIndex = 0;

                        // 为每个LOD层级分配随机选出的点
                        for (let level = 1; level <= rootLevel; level++) {
                            const count = expectedCounts[level];
                            const endIndex = currentIndex + count;

                            // 确保不超过数组边界
                            if (currentIndex >= lod1Indices.length) break;

                            for (let j = currentIndex; j < endIndex && j < lod1Indices.length; j++) {
                                const idx = lod1Indices[j];
                                lodData[idx] = level;
                            }

                            currentIndex += count;
                        }

                        // 更新统计信息（可选）
                        levelNumArray.fill(0);
                        for (let i = 0; i < result.numRows; i++) {
                            const lodLevel = Math.min(lodData[i], levelNumArray.length - 1);
                            levelNumArray[lodLevel]++;
                        }

                        console.log('重新分配后的LOD分布:', levelNumArray.slice(0, rootLevel + 1));

                    }

                } else {
                    result.getColumnByName('lod').data.fill(0);
                }
                break;
            }
        }
    }

    return result;
};

export { ProcessAction, processDataTable };
