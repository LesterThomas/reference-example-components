import { describe as group, expect, test } from 'vitest';
import { characteristicValues, setLevel, toForm, toPatch, toPayload, validateForm } from '../web/src/permissions.js';

const filled = (catalogs = ['*']) => ({ ...setLevel(setLevel({ ...toForm(), name: 'viewer' }, 'ServiceCatalog', 'Read'), 'ImportJob', 'ReadWrite'), catalogs });
const limitsOf = (permission) => permission.specificationCharacteristic?.map((c) => [c.name, characteristicValues(c)]);

group('toPayload', () => {
  test('limits catalog content to the chosen catalogs, and nothing else', () => {
    const { permissionSpecification: [catalog, job], ...set } = toPayload(filled(['c1', 'c2']));
    expect(set).toEqual({ '@type': 'PermissionSpecificationSet', '@baseType': 'PermissionSpecificationSet', name: 'viewer', involvementRole: 'viewer' });
    expect(catalog).toMatchObject({ name: 'viewer:ServiceCatalog:Read', function: 'ServiceCatalog', action: 'Read' });
    expect(limitsOf(catalog)).toEqual([['catalogId', ['c1', 'c2']]]);
    expect(limitsOf(job)).toBeUndefined();
  });
  test('writes the characteristic in the form the TMF672 service accepts', () => {
    expect(toPayload(filled()).permissionSpecification[0].specificationCharacteristic).toEqual([{
      '@type': 'CharacteristicSpecification', name: 'catalogId', valueType: 'string',
      characteristicValueSpecification: [{ '@type': 'StringCharacteristicValueSpecification', valueType: 'string', value: '*' }],
    }]);
  });
});

group('validateForm', () => {
  test('needs a deliberate choice of catalogs', () => {
    expect(validateForm(filled(null))).toHaveProperty('catalogs');
    expect(validateForm(filled([]))).toHaveProperty('catalogs');
    expect(validateForm(filled())).toEqual({});
  });
  test('does not ask for catalogs when only jobs are granted', () => {
    expect(validateForm(setLevel({ ...toForm(), name: 'a' }, 'ImportJob', 'Read'))).toEqual({});
  });
  test('needs a name and a permission', () => {
    expect(Object.keys(validateForm(toForm()))).toEqual(['name', 'permissions']);
  });
});

group('editing a stored set', () => {
  const stored = { id: '1', ...toPayload(filled(['c1'])) };
  test('round-trips without a change', () => {
    expect(toPatch(toForm(stored), stored)).toEqual({ '@type': 'PermissionSpecificationSet' });
  });
  test('leaves the permission list out when only the description changed', () => {
    expect(toPatch({ ...toForm(stored), description: 'x' }, stored)).toEqual({ '@type': 'PermissionSpecificationSet', description: 'x' });
  });
  test('clears a description', () => {
    expect(toPatch({ ...toForm({ ...stored, description: 'x' }), description: '' }, { ...stored, description: 'x' })).toHaveProperty('description', '');
  });
  test('refreshes generated permission names and keeps chosen ones', () => {
    const custom = { ...stored, permissionSpecification: [stored.permissionSpecification[0], { ...stored.permissionSpecification[1], name: 'Jobs' }] };
    const names = toPayload({ ...toForm(custom), name: 'reader' }, custom).permissionSpecification.map((p) => p.name);
    expect(names).toEqual(['reader:ServiceCatalog:Read', 'Jobs']);
  });
  test('keeps permissions the table cannot show', () => {
    const others = [
      { '@type': 'PermissionSpecification', name: 'canvasRole:read-only', function: 'canvasRole', action: 'all' },
      { '@type': 'PermissionSpecificationRef', id: 'r' },
      { ...stored.permissionSpecification[0], name: 'other scope', function: 'ServiceCategory', specificationCharacteristic: toPayload(filled(['c9'])).permissionSpecification[0].specificationCharacteristic },
    ];
    const set = { ...stored, permissionSpecification: [...stored.permissionSpecification, ...others] };
    expect(toForm(set).others).toEqual(others);
    expect(toPatch(toForm(set), set)).toEqual({ '@type': 'PermissionSpecificationSet' });
  });
  test('does not turn a missing limit into all catalogs', () => {
    const { specificationCharacteristic, ...unlimited } = stored.permissionSpecification[0];
    expect(validateForm(toForm({ ...stored, permissionSpecification: [unlimited] }))).toHaveProperty('catalogs');
  });
});
