const express    = require('express');
const cors       = require('cors');
const bodyParser = require('body-parser');
const { MongoClient, ObjectId } = require('mongodb');

const app = express();

app.use(cors());
app.use(bodyParser.json());

let db;
let client;

const MONGO_URI = "mongodb+srv://Dhanush6371:Dhanush2002@cluster0.kozns.mongodb.net/tour?appName=Cluster0";
const DB_NAME   = 'Royal_bangla';
const PORT      = process.env.PORT || 5001;

// ── MongoDB connection ──────────────────────────────────────────────────────

async function connectToMongo() {
    try {
        client = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
        await client.connect();
        db = client.db(DB_NAME);
        console.log('Connected to MongoDB');
        startServer();
    } catch (err) {
        console.error('Error connecting to MongoDB:', err.message);
        setTimeout(connectToMongo, 3000);
    }
}

const getDatabase = async () => {
    if (!db) await connectToMongo();
    return db;
};

function startServer() {
    app.listen(PORT, () => {
        console.log(`Server running on http://localhost:${PORT}`);
    });
}

// ── POST /sendOrder ─────────────────────────────────────────────────────────
// Body: { tableNumber, dishes: [{ name, quantity, image, price }], tokenId }

app.post('/sendOrder', async (req, res) => {
    try {
        const db = await getDatabase();
        const tableNumber = String(req.body.tableNumber ?? '').trim();
        const { dishes, tokenId } = req.body;

        if (!tableNumber || isNaN(tableNumber)) {
            return res.status(400).json({ error: 'A valid table number is required' });
        }
        if (!dishes || dishes.length === 0) {
            return res.status(400).json({ error: 'At least one dish is required' });
        }

        const newOrder = {
            tableNumber,
            dishes,
            tokenId: tokenId || null,
            createdAt:   new Date(),
            isDelivered: false,
        };

        const result = await db.collection('orders').insertOne(newOrder);
        console.log(`Order placed — Table ${tableNumber}, ${dishes.length} dish(es), id: ${result.insertedId}`);

        res.status(200).json({
            message: 'Order received successfully',
            orderId: result.insertedId,
            tokenId: newOrder.tokenId,
        });
    } catch (err) {
        console.error('sendOrder error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── POST /markAsDelivered ───────────────────────────────────────────────────
// Body: { orderId }

app.post('/markAsDelivered', async (req, res) => {
    try {
        const db = await getDatabase();
        const { orderId } = req.body;

        if (!orderId) {
            return res.status(400).json({ error: 'orderId is required' });
        }

        const result = await db.collection('orders').updateOne(
            { _id: new ObjectId(orderId) },
            { $set: { isDelivered: true } }
        );

        if (result.matchedCount === 0) {
            return res.status(404).json({ error: 'Order not found' });
        }

        res.status(200).json({ message: 'Order marked as delivered' });
    } catch (err) {
        console.error('markAsDelivered error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── GET /getOrders ──────────────────────────────────────────────────────────

app.get('/getOrders', async (req, res) => {
    try {
        const db = await getDatabase();
        const orders = await db.collection('orders')
            .find({})
            .sort({ createdAt: -1 })
            .toArray();
        res.status(200).json({ orders });
    } catch (err) {
        console.error('getOrders error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── POST /generateBill ──────────────────────────────────────────────────────
// Body: { tableNumber }

app.post('/generateBill', async (req, res) => {
    try {
        const db = await getDatabase();
        const { tableNumber } = req.body;

        if (!tableNumber) {
            return res.status(400).json({ error: 'Table number is required' });
        }

        // Get all delivered orders for this table that don't have a bill yet
        const orders = await db.collection('orders')
            .find({ 
                tableNumber: String(tableNumber),
                isDelivered: true,
                billId: { $exists: false }
            })
            .toArray();

        if (orders.length === 0) {
            return res.status(404).json({ error: 'No delivered orders found for this table' });
        }

        // Calculate total from all orders
        const items = [];
        let subtotal = 0;

        orders.forEach(order => {
            order.dishes.forEach(dish => {
                // Find if item already exists in bill
                const existingItem = items.find(i => i.name === dish.name);
                const price = parseFloat(String(dish.price).replace(/[^0-9.]/g, '')) || 0;
                
                if (existingItem) {
                    existingItem.quantity += dish.quantity;
                    existingItem.total += price * dish.quantity;
                } else {
                    items.push({
                        name: dish.name,
                        price: dish.price,
                        priceValue: price,
                        quantity: dish.quantity,
                        total: price * dish.quantity
                    });
                }
                subtotal += price * dish.quantity;
            });
        });

        const tax = subtotal * 0.1; // 10% tax
        const total = subtotal + tax;

        // Create bill document
        const bill = {
            tableNumber: String(tableNumber),
            items,
            subtotal,
            tax,
            total,
            isPaid: false,
            createdAt: new Date(),
            orderIds: orders.map(o => o._id)
        };

        const result = await db.collection('bills').insertOne(bill);

        // Update orders with billId
        await db.collection('orders').updateMany(
            { _id: { $in: orders.map(o => o._id) } },
            { $set: { billId: result.insertedId } }
        );

        console.log(`Bill generated for Table ${tableNumber}, Total: £${total.toFixed(2)}`);

        res.status(200).json({
            message: 'Bill generated successfully',
            billId: result.insertedId,
            bill: { ...bill, _id: result.insertedId }
        });
    } catch (err) {
        console.error('generateBill error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── GET /getBill/:tableNumber ──────────────────────────────────────────────

app.get('/getBill/:tableNumber', async (req, res) => {
    try {
        const db = await getDatabase();
        const { tableNumber } = req.params;

        // Get the most recent unpaid bill for this table
        const bill = await db.collection('bills')
            .findOne({ 
                tableNumber: String(tableNumber),
                isPaid: false
            }, 
            { sort: { createdAt: -1 } });

        if (!bill) {
            return res.status(404).json({ error: 'No active bill found for this table' });
        }

        res.status(200).json({ bill });
    } catch (err) {
        console.error('getBill error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── POST /markBillPaid ──────────────────────────────────────────────────────
// Body: { billId, tableNumber }

app.post('/markBillPaid', async (req, res) => {
    try {
        const db = await getDatabase();
        const { billId, tableNumber } = req.body;

        if (!billId) {
            return res.status(400).json({ error: 'billId is required' });
        }

        // Mark bill as paid
        const result = await db.collection('bills').updateOne(
            { _id: new ObjectId(billId) },
            { 
                $set: { 
                    isPaid: true,
                    paidAt: new Date()
                } 
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).json({ error: 'Bill not found' });
        }

        // Mark all associated orders as completed
        const bill = await db.collection('bills').findOne({ _id: new ObjectId(billId) });
        if (bill && bill.orderIds) {
            await db.collection('orders').updateMany(
                { _id: { $in: bill.orderIds } },
                { $set: { sessionCompleted: true } }
            );
        }

        console.log(`Bill ${billId} marked as paid for Table ${tableNumber || 'unknown'}`);

        res.status(200).json({ 
            message: 'Bill marked as paid',
            sessionCompleted: true
        });
    } catch (err) {
        console.error('markBillPaid error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Bootstrap ───────────────────────────────────────────────────────────────

connectToMongo();

module.exports = app;
