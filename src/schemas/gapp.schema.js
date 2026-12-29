// Schemas de validação para rotas de ativos e seguro (GAPP)
//
// Filosofia: aqui só validamos TIPO/FORMATO dos campos principais.
// Quem decide o que é obrigatório de verdade é a procedure/banco
// (sp_gapp_save_active_v2, sp_gapp_save_insurance) — evita duplicar
// regra de negócio em dois lugares e ficar dessincronizado quando o
// banco mudar. Erros de "campo obrigatório" vindos do banco chegam
// como SQLSTATE 45000 e são traduzidos para 400 pelo service.

const { BadRequestError } = require('../errors/bad-request.error');

// ─── Ativo / Veículo ────────────────────────────────────────────────

// `user_id_fk` e `work_group_fk` NÃO fazem parte deste schema de propósito —
// não são mais campos que o cliente envia. Ambos são sempre resolvidos no
// service a partir do usuário autenticado (JWT `id` → gapp_user.access_code
// → gapp_level.group_id_fk), tanto no create quanto no update. Se o cliente
// mandar, é ignorado (sobrescrito).
const activeFieldsSchema = {
    brand:              { type: 'string', maxLength: 100 },
    model:              { type: 'string', maxLength: 100 },
    number_nf:          { type: 'number' },
    date_purchase:      { type: 'string' },
    value_purchase:     { type: 'number' },
    photo:              { type: 'string', maxLength: 255 },
    change_date:        { type: 'string' },
    used_in:            { type: 'number' },
    is_vehicle:         { type: 'number', required: true, enum: [0, 1] },
    status_active:      { type: 'number' },
    units_id_fk:        { type: 'number' },
    id_active_class_fk: { type: 'number' },
};

// `quantity` (1 a 50): vários ativos iguais de uma vez — só ativo sem tipo (regras no use-case)
const createActiveSchema = { ...activeFieldsSchema, quantity: { type: 'number', min: 1, max: 50 } };

// Identificador do ativo (gapp_active_identifiers). O tipo é um código de
// gapp_identifier_type: se existe e está ativo, quem confere é o use-case.
const createActiveIdentifierSchema = {
    identifier_type:  { type: 'string', required: true, maxLength: 30 },
    identifier_value: { type: 'string', required: true, maxLength: 150 },
    is_primary:       { type: 'number', enum: [0, 1] },
};

// No update, `is_vehicle` é opcional — se não vier, o service mantém o valor
// atual do ativo (resolvido no banco), em vez de exigir reenvio a cada PUT.
const updateActiveSchema = {
    ...activeFieldsSchema,
    is_vehicle: { type: 'number', required: false, enum: [0, 1] },
    active_id: { type: 'number', required: true },
    // Motivo da desativação (obrigatório ao desativar; mínimo conferido no use-case)
    status_reason: { type: 'string', maxLength: 255 },
};

/**
 * Valida a coerência entre `is_vehicle` e os sub-objetos `vehicle`/`insurance`.
 * Não valida campo a campo dentro deles — isso fica a cargo da procedure.
 */
function validateVehicleAndInsurancePayload(req, res, next) {
    const { is_vehicle, vehicle, insurance } = req.body || {};
    const isVehicle = Number(is_vehicle) === 1;

    if (insurance != null) {
        if (typeof insurance !== 'object' || Array.isArray(insurance)) {
            return next(new BadRequestError("'insurance' deve ser um objeto."));
        }
    }

    next();
}

// ─── Seguro (standalone) ────────────────────────────────────────────
//
// Tipos abaixo conferidos contra a assinatura real de
// `sp_gapp_save_insurance` (não são mais um chute).

const insuranceCommonSchema = {
    ins_id_fk:         { type: 'number' },
    cov_id_fk:         { type: 'number' },
    util_id_fk:        { type: 'number' },
    status_insurance:  { type: 'number' },
    risk_cep:          { type: 'string', maxLength: 30 },
    policy_number:     { type: 'number' },
    proposal_number:   { type: 'number' },
    date_init:         { type: 'string' },
    date_final:        { type: 'string' },
    insurance_value:   { type: 'number' },
    deductible_value:  { type: 'number' },
    deductible_type:   { type: 'string', maxLength: 45 },
    form_payment:      { type: 'string', maxLength: 100 },
    iof_value:         { type: 'number' },
    adjustment_factor: { type: 'string', maxLength: 50 },
    backup_car:        { type: 'number' },
};

// Create = novo registro de seguro para um veículo (desativa o anterior, se houver)
const createInsuranceSchema = {
    ...insuranceCommonSchema,
    active_id_fk: { type: 'number', required: true }
};

// Update = edita um registro de seguro existente pelo id
const updateInsuranceSchema = {
    ...insuranceCommonSchema,
    id_insurance: { type: 'number', required: true }
};

// ─── Smartphone (standalone) ────────────────────────────────────────────
const smartphoneCommonSchema = {
    imei_1:            { type: 'string', maxLength: 15, required: true },
    imei_2:            { type: 'string', maxLength: 15 },
    payment_method:    { type: 'string' },
    observations:      { type: 'string' },
    sim_biding_id_fk:  { type: 'number', required: true },
}

const createSmartphoneSchema = {
    ...smartphoneCommonSchema,
    active_id_fk: { type: 'number', required: true }
}

const updateSmartphoneSchema = {
    ...smartphoneCommonSchema,
    smart_id_fk: { type: 'number', required: true }
}

// ─── SIM (standalone) ──────────────────────────────────────────────────

const simCommonSchema = {
    number:            { type: 'string', maxLength: 14, required: true },
    serial_number:     { type: 'string', maxLength: 45 },
    operator_id_fk:    { type: 'number', required: true },
}

const createSimSchema = {
    ...simCommonSchema,
    active_id_fk:      { type: 'number', required: true }
}

const updateSimSchema = {
    ...simCommonSchema,
    sim_id:            { type: 'number', required: true }
}
// ─── Consulta (GET) ─────────────────────────────────────────────────

const listActiveQuerySchema = {
    active_id:            { type: 'number' },
    brand:                { type: 'string', maxLength: 100 },
    model:                { type: 'string', maxLength: 100 },
    number_nf:            { type: 'number' },
    is_vehicle:           { type: 'number', enum: [0, 1] },
    status_active:        { type: 'number' },
    units_id_fk:          { type: 'number' },
    id_active_class_fk:   { type: 'number' },
    active_type_id_fk:    { type: 'number' },
    user_id_fk:           { type: 'number' },
    work_group_fk:        { type: 'number' },
    used_in:              { type: 'number' },
    date_purchase_from:   { type: 'string' },
    date_purchase_to:     { type: 'string' },
    license_plates:       { type: 'string' },
    imei:                 { type: 'string', maxLength: 20 },
    number:               { type: 'string', maxLength: 20 },
    serial_number:        { type: 'string', maxLength: 40 },
    page:                 { type: 'number', min: 1 },
    limit:                { type: 'number', min: 1, max: 100 },
};

const listVehicleQuerySchema = {
    vehicle_id:       { type: 'number' },
    active_id_fk:     { type: 'number' },
    license_plates:   { type: 'string', maxLength: 45 },
    chassi:           { type: 'string', maxLength: 40 },
    renavam:          { type: 'string', maxLength: 45 },
    color:            { type: 'string', maxLength: 45 },
    fuel_type_id_fk:  { type: 'number' },
    year:             { type: 'number' },
    year_model:       { type: 'number' },
    directed_by:      { type: 'number' },
    shielding:        { type: 'number', enum: [0, 1] },
    status_active:    { type: 'number' },
    units_id_fk:      { type: 'number' },
    page:             { type: 'number', min: 1 },
    limit:            { type: 'number', min: 1, max: 100 },
};

const listInsuranceQuerySchema = {
    id_insurance:      { type: 'number' },
    active_id_fk:      { type: 'number' },
    status_insurance:  { type: 'number' },
    ins_id_fk:         { type: 'number' },
    cov_id_fk:         { type: 'number' },
    util_id_fk:        { type: 'number' },
    policy_number:     { type: 'number' },
    proposal_number:   { type: 'number' },
    date_init_from:    { type: 'string' },
    date_init_to:      { type: 'string' },
    date_final_from:   { type: 'string' },
    date_final_to:     { type: 'string' },
    page:              { type: 'number', min: 1 },
    limit:             { type: 'number', min: 1, max: 100 },
};

// ─── Despesas de Ativo ──────────────────────────────────────────────
//
// `local` (JSON) não entra aqui de propósito, mesma filosofia dos outros
// campos JSON deste arquivo — validado apenas pelo banco (NOT NULL).
// `active_id_fk` é obrigatório: toda despesa tem que estar vinculada a um
// ativo. O service valida que o ativo pertence ao work_group_fk do usuário
// antes de aceitar.

const expenseFieldsSchema = {
    date:           { type: 'string', required: true },
    hour:           { type: 'string', required: true },
    description:    { type: 'string', required: true, maxLength: 255 },
    total_value:    { type: 'number', required: true },
    discount:       { type: 'number' },
    provider:       { type: 'string', maxLength: 255 },
    exp_type_id_fk: { type: 'number', required: true },
    driver_id_fk:   { type: 'number' },
    active_id_fk:   { type: 'number', required: true },
    coupon_number:  { type: 'number' },
    store_id_fk:    { type: 'number' },
};

const createExpenseSchema = { ...expenseFieldsSchema };

const updateExpenseSchema = {
    ...expenseFieldsSchema,
    status_expen: { type: 'number', enum: [0, 1] }
};

const listExpensesQuerySchema = {
    expen_id:       { type: 'number' },
    hour:           { type: 'string' },
    active_id_fk:   { type: 'number' },
    is_vehicle:     { type: 'number' },
    exp_type_id_fk: { type: 'number' },
    description:    { type: 'string' },
    status_expen:   { type: 'number', enum: [0, 1] },
    date_start:     { type: 'string' },
    date_end:       { type: 'string' },
    page:           { type: 'number', min: 1 },
    limit:          { type: 'number', min: 1, max: 100 },
};

// Baseada na pcr_select_filtered_expenses (legado) — mesmos filtros +
// isolamento por work_group_fk, que o legado não tinha.
const listVehicleExpensesQuerySchema = {
    ...listExpensesQuerySchema,
    vehicle_id:      { type: 'number' },
    license_plates:  { type: 'string' },
    unit_id:         { type: 'number' },
    unit_name:       { type: 'string' },
};

/**
 * Cada exp_type_id_fk exige um objeto específico no body (exceto 6 —
 * Outros, que não tem tabela de detalhe). Só checa a presença/formato do
 * objeto — os campos dentro dele seguem a mesma filosofia do arquivo
 * (validados pelo banco via NOT NULL).
 */
const EXPENSE_TYPE_DETAIL_FIELD = {
    1: 'fuel',
    2: 'maintenance',
    3: 'sinister',
    4: 'fine',
    5: 'insurance',
};

function validateExpenseTypePayload(req, res, next) {
    const typeId = Number(req.body?.exp_type_id_fk);
    const requiredField = EXPENSE_TYPE_DETAIL_FIELD[typeId];

    if (!requiredField) return next(); // 6 (Outros) — nenhum objeto exigido

    const value = req.body[requiredField];
    if (value == null || typeof value !== 'object' || Array.isArray(value)) {
        return next(new BadRequestError(
            `'${requiredField}' é obrigatório como objeto quando exp_type_id_fk = ${typeId}.`
        ));
    }
    next();
}

// ─── Loja ───────────────────────────────────────────────────────────

const storeFieldsSchema = {
    cnpj:         { type: 'string', maxLength: 14 },
    name:         { type: 'string', required: true, maxLength: 60 },
    street:       { type: 'string', required: true, maxLength: 255 },
    district:     { type: 'string', maxLength: 100 },
    city:         { type: 'string', required: true, maxLength: 100 },
    state:        { type: 'string', required: true, minLength: 2, maxLength: 2 },
    number:       { type: 'number', required: true },
    zip_code:     { type: 'string', required: true, maxLength: 10 },
    complement:   { type: 'string', maxLength: 100 },
    status_store: { type: 'number', enum: [0, 1] },
};

const createStoreSchema = { ...storeFieldsSchema };
const updateStoreSchema = { ...storeFieldsSchema };

const listStoreQuerySchema = {
    store_id:          { type: 'number' },
    cnpj:              { type: 'string', maxLength: 14 },
    name:              { type: 'string', maxLength: 60 },
    city:              { type: 'string', maxLength: 100 },
    state:             { type: 'string', maxLength: 2 },
    status_store:      { type: 'number', enum: [0, 1] },
    active_type_id_fk: { type: 'number' },
    page:              { type: 'number' },
    limit:             { type: 'number' },
};

const nfFieldSchema = {
    number_nf:         { type: 'string', maxLength: 30 },
    dt_issue:          { type: 'string' },
    dt_delivery:       { type: 'string' },
    hr_exit:           { type: 'string' },
    expen_id_fk:       { type: 'number' },
    user_id_fk:        { type: 'number' },
    nf_key:            { type: 'string', maxLength: 100 },
}

const listNfQuerySchema = {
    nf_id:        { type: 'number' },
    number_nf:    { type: 'string', maxLength: 30 },
    dt_issue:     { type: 'string' },
    dt_delivery:  { type: 'string' },
    hr_exit:      { type: 'string' },
    expen_id_fk:  { type: 'number' },
    user_id_fk:   { type: 'number' },
    nf_key:       { type: 'string', maxLength: 100 },
    page:         { type: 'number' },
    limit:        { type: 'number' },
}

const createNfSchema = {...nfFieldSchema}
const updateNfSchema = {
    ...nfFieldSchema,
    nf_id:        { type: 'number' },
}

const maintenanceSchema = {
    technician:             { type: 'string' },
    service_value:          { type: 'number' },
    value_parts:            { type: 'number' },
    km_day:                 { type: 'number' },
    km_next:                { type: 'number' },
    date_next:              { type: 'string' },
    warranty:               { type: 'number' },
    validity:               { type: 'string' },
    expen_id_fk:            { type: 'number' },
    maint_process_id_fk:    { type: 'number' },
}

// `required` (antes `require`, que o validador não conhece: nada era obrigatório)
const fuelSchema = {
    fuel_id:        { type: 'number' },
    liter_value:    { type: 'number' },
    coupon_number:  { type: 'number' }, // o cupom vem na despesa, não no detalhe
    km_day:         { type: 'number', required: true },
    liter_qtd:      { type: 'number', required: true },
    expen_id_fk:    { type: 'number' },
    fuel_type_id_fk:{ type: 'number', required: true },
    item_number:    { type: 'number' },
    detail:         { type: 'string' },
}

const finesSchema = {
    fine_id:                { type: 'number' },
    infraction:             { type: 'string', required: true },
    ait:                    { type: 'string', required: true },
    gravity:                { type: 'string', required: true },
    points:                 { type: 'number', required: true },
    article_ctb:            { type: 'string', required: true },
    offending_driver:       { type: 'number' },
    offending_driver_date:  { type: 'string' },
    expen_id_fk:            { type: 'number' },
    infraction_id_fk:       { type: 'number' },
}

const createSimBidingSchema = {
    sim_1_id_fk:    { type: 'number' },
    sim_2_id_fk:    { type: 'number' },
}

const updateSimBidingSchema = {
    ...createSimBidingSchema,
    sim_biding_id:  { type: 'number', required: true}
}

const createOperatorSchema = {
    name:   { type: 'string'}
}

const updateOperatorSchema = {
    ...createOperatorSchema,
    operator_id: { type: 'number', required: true}
}

// ─── Termos de ativo ────────────────────────────────────────────────

// `created_by`, `file_id_fk` e `file_name` NÃO fazem parte destes schemas:
// saem do usuário autenticado e do upload (FileService). O arquivo vem no
// campo multipart `file` e é exigido pelo use-case no cadastro.
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const assetTermFieldsSchema = {
    reponsible_name:         { type: 'string', maxLength: 100 },
    reponsible_registration: { type: 'string', maxLength: 7 },
    active_id_fk:            { type: 'number', min: 1 },
};

const createAssetTermSchema = {
    reponsible_name:         { ...assetTermFieldsSchema.reponsible_name, required: true },
    reponsible_registration: { ...assetTermFieldsSchema.reponsible_registration, required: true },
    active_id_fk:            { ...assetTermFieldsSchema.active_id_fk, required: true },
};

const updateAssetTermSchema = { ...assetTermFieldsSchema };

/** Vínculo sem termo ("Aguardando termo"): JSON, sem arquivo. Matrícula decide o vínculo. */
const linkAssetTermSchema = { ...createAssetTermSchema };

/** Vincular (1) ou desvincular (0) o colaborador de um termo. */
const assetTermStatusSchema = {
    status_term: { type: 'number', enum: [0, 1], required: true },
};

const listAssetTermQuerySchema = {
    status_term:     { type: 'number', enum: [0, 1] },
    include_pending: { type: 'number', enum: [0, 1] },
    asset_term_id:           { type: 'number' },
    reponsible_name:         { type: 'string', maxLength: 100 },
    reponsible_registration: { type: 'string', maxLength: 7 },
    active_id_fk:            { type: 'number' },
    asset_type:              { type: 'string', enum: ['generic', 'vehicle', 'smartphone', 'sim'] },
    license_plates:          { type: 'string', maxLength: 10 },
    imei:                    { type: 'string', maxLength: 20 },
    number:                  { type: 'string', maxLength: 20 },
    serial_number:           { type: 'string', maxLength: 40 },
    date_start:              { type: 'string', pattern: DATE_PATTERN },
    date_end:                { type: 'string', pattern: DATE_PATTERN },
    page:                    { type: 'number', min: 1 },
    limit:                   { type: 'number', min: 1, max: 100 },
};

// Moldes de termo: tipo e campos dinâmicos são conferidos no use-case
// (catálogo em domain/gapp/asset-term/term-template.fields).
const ASSET_TERM_TYPES = ['generic', 'vehicle', 'smartphone', 'sim'];

const assetTermTemplateFieldsSchema = {
    name:            { type: 'string', maxLength: 100 },
    asset_type:      { type: 'string', enum: ASSET_TERM_TYPES },
    content:         { type: 'string', maxLength: 60000 },
    status_template: { type: 'number', enum: [0, 1] },
};

const createAssetTermTemplateSchema = {
    ...assetTermTemplateFieldsSchema,
    name:       { ...assetTermTemplateFieldsSchema.name, required: true },
    asset_type: { ...assetTermTemplateFieldsSchema.asset_type, required: true },
    content:    { ...assetTermTemplateFieldsSchema.content, required: true },
};

const updateAssetTermTemplateSchema = { ...assetTermTemplateFieldsSchema };

const listAssetTermTemplateQuerySchema = {
    asset_type:      { type: 'string', enum: ASSET_TERM_TYPES },
    status_template: { type: 'number', enum: [0, 1] },
    name:            { type: 'string', maxLength: 100 },
};

// ─── Auditoria de ativos ────────────────────────────────────────────
// `active_ids` (lista) e `additional_items` (objeto) não cabem no validador
// genérico — são conferidos no use-case (domain/gapp/active-audit).
// Valores aceitos de identifier_type/asset_condition/lifecycle_status também
// ficam no domínio; vínculos (setor ∈ unidade, classe ∈ tipo) são lidos no banco.

// Abertura: nome obrigatório; `scope` (lista de lojas do Protheus) e
// `active_ids` são conferidos no domínio (audit-opening.rules). Sem
// `active_ids` entram todos os ativos da classe/tipo.
const openActiveAuditSchema = {
    audit_name:         { type: 'string', required: true, maxLength: 150 },
    date_deadline:      { type: 'string', pattern: DATE_PATTERN },
    id_active_class_fk: { type: 'number', min: 1 },
    active_type_id_fk:  { type: 'number', min: 1 },
};

const activeAuditItemFieldsSchema = {
    identifier_type:  { type: 'string', maxLength: 30 },
    identifier_value: { type: 'string', maxLength: 150 },
    asset_condition:  { type: 'string', maxLength: 50 },
    lifecycle_status: { type: 'string', maxLength: 30 },
    observations:     { type: 'string', maxLength: 5000 },
    // Transferência GAPP: motivo e setor de destino obrigatórios quando
    // is_transfer = 1 (conferido no domínio). A origem vem de gapp_active.used_in.
    is_transfer:         { type: 'number', enum: [0, 1] },
    transfer_reason:     { type: 'string', maxLength: 500 },
    transfer_dep_id_fk:  { type: 'number', min: 1 },
    // 1 = procurado e não encontrado: dispensa identificador, condição e ciclo de vida
    is_not_found:        { type: 'number', enum: [0, 1] },
};

// Identificador, condição e ciclo de vida são obrigatórios só para ativo
// encontrado — conferido no domínio (normalizeRegistration), não aqui.
const registerActiveAuditItemSchema = {
    ...activeAuditItemFieldsSchema,
    active_id_fk:     { type: 'number', required: true, min: 1 },
};

const updateActiveAuditItemSchema = { ...activeAuditItemFieldsSchema };

// Conferência pelo identificador: só o número é obrigatório; o tipo, se vier,
// restringe a busca (tipo cadastrado, valores e espaços conferidos no use-case)
const identifyActiveAuditQuerySchema = {
    identifier_type:  { type: 'string', maxLength: 30 },
    identifier_value: { type: 'string', required: true, maxLength: 150 },
};

// Tipos de identificador (Configurações do GAPP). Formato do código e
// tipo do sistema conferidos no use-case; o código não muda no PUT.
const createIdentifierTypeSchema = {
    type_code:      { type: 'string', required: true, maxLength: 30 },
    description:    { type: 'string', required: true, maxLength: 80 },
    status_type:    { type: 'number', enum: [0, 1] },
};
const updateIdentifierTypeSchema = {
    description:    { type: 'string', maxLength: 80 },
    status_type:    { type: 'number', enum: [0, 1] },
};
const listIdentifierTypeQuerySchema = { status: { type: 'number', enum: [0, 1] } };

// Finalização: `apply_corrections` = aplicar no cadastro (gapp_active) as
// transferências (used_in) e os descartes (status_active = 0) da conferência.
// `apply_corrections` não muda mais nada (a finalização sempre corrige o cadastro);
// segue aceito para o front antigo não receber 400 durante a publicação.
const finishActiveAuditSchema = {
    apply_corrections: { type: 'boolean' },
};

const cancelActiveAuditSchema = {
    reason: { type: 'string', maxLength: 500 },
};

const listActiveAuditQuerySchema = {
    audit_id:     { type: 'number', min: 1 },
    active_id:    { type: 'number', min: 1 },
    audit_name:   { type: 'string', maxLength: 150 },
    status_audit: { type: 'number', enum: [0, 1, 2, 3, 4] },
    date_start:   { type: 'string', pattern: DATE_PATTERN },
    date_end:     { type: 'string', pattern: DATE_PATTERN },
    page:         { type: 'number', min: 1 },
    limit:        { type: 'number', min: 1, max: 100 },
};

module.exports = {
    createActiveSchema,
    createActiveIdentifierSchema,
    updateActiveSchema,
    validateVehicleAndInsurancePayload,
    createInsuranceSchema,
    updateInsuranceSchema,
    listActiveQuerySchema,
    listVehicleQuerySchema,
    listInsuranceQuerySchema,
    createExpenseSchema,
    updateExpenseSchema,
    listExpensesQuerySchema,
    listVehicleExpensesQuerySchema,
    validateExpenseTypePayload,
    createStoreSchema,
    updateStoreSchema,
    listStoreQuerySchema,
    nfFieldSchema,
    listNfQuerySchema,
    createNfSchema,
    updateNfSchema,
    maintenanceSchema,
    fuelSchema,
    finesSchema,
    createSmartphoneSchema,
    updateSmartphoneSchema,
    createSimBidingSchema,
    updateSimBidingSchema,
    createOperatorSchema,
    updateOperatorSchema,
    createSimSchema,
    updateSimSchema,
    createAssetTermSchema,
    updateAssetTermSchema,
    linkAssetTermSchema,
    assetTermStatusSchema,
    listAssetTermQuerySchema,
    createAssetTermTemplateSchema,
    updateAssetTermTemplateSchema,
    listAssetTermTemplateQuerySchema,
    openActiveAuditSchema,
    registerActiveAuditItemSchema,
    updateActiveAuditItemSchema,
    cancelActiveAuditSchema,
    finishActiveAuditSchema,
    identifyActiveAuditQuerySchema,
    listActiveAuditQuerySchema,
    createIdentifierTypeSchema,
    updateIdentifierTypeSchema,
    listIdentifierTypeQuerySchema,
};
