/**
 * @fileoverview Quais ids citados no `changes` do histórico viram nome na tela.
 * O histórico guarda ids (como o banco guarda); o nome é resolvido na leitura.
 *
 * @module modules/global/domain/gapp/active-history/history-refs.rules
 */

/** Campo do `changes` → grupo de nomes. */
const REF_FIELDS = Object.freeze({
    used_in: 'departments', dep_id_fk: 'departments', origin_dep_id_fk: 'departments',
    units_id_fk: 'units', unit_id_fk: 'units', origin_unit_id_fk: 'units',
    reason_id_fk: 'reasons',
    id_active_class_fk: 'classes',
});

const parse = changes => (typeof changes === 'string' ? JSON.parse(changes) : changes ?? {});

/** Valor simples ou par { from, to }. */
const valuesOf = value => (value && typeof value === 'object' ? [value.from, value.to] : [value]);

/** @returns {{ units: number[], departments: number[], reasons: number[], classes: number[] }} */
function collectRefIds(events) {
    const ids = { units: new Set(), departments: new Set(), reasons: new Set(), classes: new Set() };
    for (const event of events) {
        for (const [field, value] of Object.entries(parse(event.changes))) {
            const group = REF_FIELDS[field];
            if (group) valuesOf(value).filter(v => v != null).forEach(v => ids[group].add(Number(v)));
        }
    }
    return Object.fromEntries(Object.entries(ids).map(([group, set]) => [group, [...set]]));
}

module.exports = { REF_FIELDS, collectRefIds, parseChanges: parse };
