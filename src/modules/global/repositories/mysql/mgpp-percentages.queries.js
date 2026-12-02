function sqlListPercentage() {
    return `SELECT * FROM global.mg_percentage`
}

function sqlInsertPercentage() {
    return `INSERT INTO global.mg_percentage (
                id_user_fk, 
                costcenter_code, 
                branch_code,
                value_percentage_sale, 
                value_percentage_loss, 
                value_sector_percentage 
            ) VALUES (
                ?, ?, ?, ?, ?, ?
            )`
};

function sqlGetTotalPercentageSector(branchCode, costcenterCode) {
    return `SELECT sum(value_sector_percentage) as total FROM global.mg_percentage WHERE branch_code = ${branchCode} AND costcenter_code != ${costcenterCode}`
}

function buildInsertPercentage(data) {
    return [
        data.id_user_fk ?? null,
        data.costcenter_code ?? null,
        data.branch_code ?? null,
        data.value_percentage_sale ?? null,
        data.value_percentage_loss ?? null,
        data.value_sector_percentage ?? null
    ]
}

function sqlUpdatePercentage() {
    return `UPDATE global.mg_percentage SET 
                id_user_fk = ?,
                costcenter_code = ?,             
                branch_code = ?,
                value_percentage_sale = ?,
                value_percentage_loss = ?,
                value_sector_percentage = ?
            WHERE id_percentage = ?`
}

function buildUpdatePercentage(data, id) {
    return [
        data.id_user_fk ?? null,
        data.costcenter_code ?? null,
        data.branch_code ?? null,
        data.value_percentage_sale ?? null,
        data.value_percentage_loss ?? null,
        data.value_sector_percentage ?? null,
        id ?? null
    ]
}

/**
 * Setores da loja com as subdivisões ativas e os encarregados vigentes, numa
 * consulta só (antes, uma requisição por setor). Lista vazia vem como `[]`,
 * não `null`. Params: [branch_code].
 */
function sqlGetPercentagesByBranchCode() {
    return `
        SELECT 
            p.*, 
            COALESCE((
                SELECT JSON_ARRAYAGG(JSON_OBJECT(
                    'id_subdivision', s.id_subdivision,
                    'sub_code', s.sub_code,
                    'sub_name', s.sub_name
                ))
                FROM global.mg_percentage_subdivision AS s 
                WHERE p.id_percentage = s.id_percentage_fk AND s.is_active = 1
            ), JSON_ARRAY()) AS subdivisions,
            COALESCE((
                SELECT JSON_ARRAYAGG(JSON_OBJECT(
                    'id_employee', e.id_employee,
                    'employee_name', e.employee_name,
                    'employee_branch_code', e.employee_branch_code,
                    'employee_mat', e.employee_mat,
                    'valid_from', DATE_FORMAT(e.valid_from, '%Y-%m-%d')
                ))
                FROM global.mg_percentage_employee AS e
                WHERE p.id_percentage = e.id_percentage_fk AND e.valid_to IS NULL
            ), JSON_ARRAY()) AS employees
        FROM global.mg_percentage AS p
        WHERE p.branch_code = ?`
}


module.exports = { sqlListPercentage, sqlInsertPercentage, sqlUpdatePercentage, buildInsertPercentage, buildUpdatePercentage, sqlGetTotalPercentageSector, sqlGetPercentagesByBranchCode }
