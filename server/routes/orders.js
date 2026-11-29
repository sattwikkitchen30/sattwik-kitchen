const router = require('express').Router();
const c = require('../controllers/orderController');
const { authRequired } = require('../middleware/auth');
const { customerAuthRequired } = require('../middleware/customerAuth');

router.post('/', customerAuthRequired, c.createOrder);
router.post('/manual', authRequired, c.createManualOrder);
router.get('/', authRequired, c.listOrders);
router.get('/customer-preparation', authRequired, c.customerPreparation);
router.get('/:id', authRequired, c.getOrder);
router.get('/:id/payments', authRequired, c.getPayments);
router.post('/:id/payments', authRequired, c.addPayment);
router.put('/:id/amount', authRequired, c.updateAmount);
router.put('/:id/tiffin-items', authRequired, c.updateTiffinItems);
router.put('/:id/status', authRequired, c.updateStatus);
router.put('/:id/break', authRequired, c.setOrderBreak);
router.delete('/:id/break', authRequired, c.clearOrderBreak);
router.put('/:id/pickup-date', authRequired, c.updatePickupDate);
router.put('/:id/tiffin-end-date', authRequired, c.updateTiffinEndDate);
router.put('/:id/assign', authRequired, c.assignDeliveryMember);
router.put('/:id/ranking', authRequired, c.updateDeliveryRanking);
router.get('/:id/comments', authRequired, c.getOrderComments);
router.post('/:id/comments', authRequired, c.addOrderComment);
router.delete('/:id', authRequired, c.deleteOrder);

module.exports = router;
