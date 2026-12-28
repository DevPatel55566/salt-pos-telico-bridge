// GET /api/menu?storeId=123 — fetch Salt menu for a store (for mapping).
// Salt: GET /stores/{storeId}/menu, GET /stores/{storeId}/menu/items/{id}
const { salt, ok, fail } = require('../lib/salt');
module.exports = async (req, res) => {
  try {
    const storeId = req.query.storeId || process.env.SALT_STORE_ID;
    if (!storeId) return fail(res, 'No storeId. Pass ?storeId= or set SALT_STORE_ID.');
    const menu = await salt(`/stores/${encodeURIComponent(storeId)}/menu`);
    return ok(res, { success: true, store_id: storeId, menu });
  } catch (e) { return fail(res, `Salt POS could not fetch the menu: ${e.message}`, { salt_status: e.status || null }); }
};
